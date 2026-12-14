-- ============================================================================
-- SHELLBY ENTERPRISE — Supabase PostgreSQL Schema & Row-Level Security (RLS)
-- Idempotent migration: safe to run multiple times without deleting data.
-- Currency: USD (stored strictly as integer cents to avoid rounding errors)
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1. User Profiles (extends auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null unique,
  phone text default '',
  company text default '',
  delivery_location text default '',
  delivery_address text default '',
  role text not null default 'customer' check (role in ('customer', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Automatically create a customer profile when a user signs up via Supabase Auth
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, email, phone, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    new.email,
    coalesce(new.raw_user_meta_data->>'phone', ''),
    'customer'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Helper function to check admin role without RLS recursion
create or replace function public.is_admin()
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- 2. General Supplies Products
create table if not exists public.products (
  id text primary key,
  sku text not null unique,
  name text not null,
  category text not null check (category in (
    'Office Stationery',
    'Cleaning & Hygiene',
    'Electronics & IT',
    'Safety Equipment',
    'General Business Supplies'
  )),
  description text not null,
  unit_label text not null default 'Unit',
  price_cents integer not null check (price_cents >= 0),
  stock_qty integer not null default 0 check (stock_qty >= 0),
  image_url text not null,
  featured boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Website Development Packages
create table if not exists public.web_packages (
  id text primary key,
  code text not null unique,
  name text not null,
  starting_price_cents integer not null check (starting_price_cents >= 0),
  summary text not null,
  features jsonb not null default '[]'::jsonb,
  turnaround text not null default '1-3 weeks',
  is_active boolean not null default true,
  sort_order integer not null default 1,
  updated_at timestamptz not null default now()
);

-- 4. Site Settings (Admin-configurable pricing, contact, and crypto network)
create table if not exists public.site_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- 5. Orders
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  user_id uuid references auth.users(id) on delete set null,
  customer_name text not null,
  customer_email text not null,
  customer_phone text not null,
  delivery_location text not null default '',
  delivery_address text not null default '',
  order_instructions text default '',
  subtotal_cents integer not null check (subtotal_cents >= 0),
  delivery_fee_cents integer not null default 0 check (delivery_fee_cents >= 0),
  tax_cents integer not null default 0 check (tax_cents >= 0),
  total_cents integer not null check (total_cents >= 0),
  payment_method text not null check (payment_method in ('PayPal', 'Bank Transfer', 'Crypto')),
  payment_status text not null default 'Pending Verification' check (payment_status in (
    'Unpaid',
    'Pending Verification',
    'Verified (PayPal)',
    'Verified (Admin)',
    'Failed'
  )),
  payment_reference text default '',
  payment_proof_url text default '',
  crypto_network text default '',
  paypal_order_id text default '',
  paypal_capture_id text default '',
  order_status text not null default 'Pending confirmation' check (order_status in (
    'Pending confirmation',
    'Awaiting payment',
    'Payment verification',
    'Processing',
    'Completed',
    'Cancelled'
  )),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. Order Items
create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  item_type text not null check (item_type in ('product', 'web_package')),
  item_id text not null,
  item_name text not null,
  unit_price_cents integer not null check (unit_price_cents >= 0),
  quantity integer not null check (quantity > 0),
  subtotal_cents integer not null check (subtotal_cents >= 0),
  custom_requirements jsonb
);

-- 7. Inquiries & Custom Web Quotation Requests
create table if not exists public.inquiries (
  id uuid primary key default gen_random_uuid(),
  inquiry_type text not null check (inquiry_type in ('contact', 'custom_web_quote', 'business_enquiry')),
  full_name text not null,
  email text not null,
  phone text default '',
  company text default '',
  subject text default '',
  message text not null,
  details jsonb default '{}'::jsonb,
  status text not null default 'New' check (status in ('New', 'Reviewed', 'Quoted')),
  created_at timestamptz not null default now()
);

-- ============================================================================
-- Enable Row Level Security (RLS) & Idempotent Policies (Atomic Transaction)
-- ============================================================================
begin;

alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.web_packages enable row level security;
alter table public.site_settings enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.inquiries enable row level security;

-- Profiles policies
drop policy if exists "Users can view own profile" on public.profiles;
create policy "Users can view own profile" on public.profiles
  for select using (auth.uid() = id or public.is_admin());

drop policy if exists "Users can update own non-role profile fields" on public.profiles;
create policy "Users can update own non-role profile fields" on public.profiles
  for update using (auth.uid() = id)
  with check (
    auth.uid() = id
    and role = (select role from public.profiles where id = auth.uid())
  );

drop policy if exists "Admins can manage profiles" on public.profiles;
create policy "Admins can manage profiles" on public.profiles
  for all using (public.is_admin());

-- Products policies
drop policy if exists "Anyone can view active products" on public.products;
create policy "Anyone can view active products" on public.products
  for select using (is_active = true or public.is_admin());

drop policy if exists "Admins can manage products" on public.products;
create policy "Admins can manage products" on public.products
  for all using (public.is_admin());

-- Web packages policies
drop policy if exists "Anyone can view active web packages" on public.web_packages;
create policy "Anyone can view active web packages" on public.web_packages
  for select using (is_active = true or public.is_admin());

drop policy if exists "Admins can manage web packages" on public.web_packages;
create policy "Admins can manage web packages" on public.web_packages
  for all using (public.is_admin());

-- Site settings policies
drop policy if exists "Anyone can view site settings" on public.site_settings;
create policy "Anyone can view site settings" on public.site_settings
  for select using (true);

drop policy if exists "Admins can manage site settings" on public.site_settings;
create policy "Admins can manage site settings" on public.site_settings
  for all using (public.is_admin());

-- Orders policies
drop policy if exists "Users can view own orders" on public.orders;
create policy "Users can view own orders" on public.orders
  for select using (user_id = auth.uid() or public.is_admin());

drop policy if exists "Admins can manage orders" on public.orders;
create policy "Admins can manage orders" on public.orders
  for all using (public.is_admin());

-- Order items policies
drop policy if exists "Users can view own order items" on public.order_items;
create policy "Users can view own order items" on public.order_items
  for select using (
    exists (
      select 1 from public.orders o
      where o.id = order_items.order_id
      and (o.user_id = auth.uid() or public.is_admin())
    )
  );

drop policy if exists "Admins can manage order items" on public.order_items;
create policy "Admins can manage order items" on public.order_items
  for all using (public.is_admin());

-- Inquiries policies
drop policy if exists "Anyone can submit inquiries" on public.inquiries;
create policy "Anyone can submit inquiries" on public.inquiries
  for insert with check (true);

drop policy if exists "Admins can view and manage inquiries" on public.inquiries;
create policy "Admins can view and manage inquiries" on public.inquiries
  for select using (public.is_admin());

drop policy if exists "Admins can update inquiries" on public.inquiries;
create policy "Admins can update inquiries" on public.inquiries
  for update using (public.is_admin());

commit;

-- ============================================================================
-- Seed Default Website Packages & Site Settings (Preserve Existing Rows)
-- ============================================================================
insert into public.web_packages (id, code, name, starting_price_cents, summary, features, turnaround, sort_order)
values
  ('pkg-starter', 'SE-WEB-STARTER', 'Starter Website', 10000,
   'Clean, mobile-friendly starter website ideal for new businesses, consultants, and community organizations.',
   '["Up to 4 pages", "Mobile-friendly design", "Contact information", "Basic SEO setup"]'::jsonb,
   '5-7 business days', 1),
  ('pkg-business', 'SE-WEB-BUSINESS', 'Business Website', 20000,
   'Professional corporate website built to generate enquiries with WhatsApp, forms, and social media links.',
   '["Up to 8 pages", "Professional business design", "Contact forms", "WhatsApp integration", "Basic SEO", "Social media integration"]'::jsonb,
   '1-2 weeks', 2),
  ('pkg-ecommerce', 'SE-WEB-ECOMMERCE', 'E-Commerce Website', 40000,
   'Complete online store with product catalogue, shopping cart, customer checkout, payment integration, and inventory tools.',
   '["Product catalogue", "Shopping cart", "Customer checkout", "Payment integration", "Product management", "Responsive design"]'::jsonb,
   '2-4 weeks', 3)
on conflict do nothing;

insert into public.site_settings (key, value)
values
  ('pricing_config', '{"delivery_fee_cents": 0, "tax_rate_bps": 0, "tax_label": "Tax"}'::jsonb),
  ('contact_config', '{"email": "shellbyenterprise@gmail.com", "whatsapp_number": "", "location": "Kenya"}'::jsonb),
  ('payment_config', '{"paypal_email": "shellbyenterprise@gmail.com", "bank_name": "KCB Bank", "account_name": "Shellby Enterprise", "account_number": "1334694141", "swift_bic": "KCBLKENX", "crypto_currency": "USDT", "crypto_wallet": "XKO5125cDd36d67e270B69D3969c02ECCB763c9dE61", "crypto_network": "", "crypto_enabled": false}'::jsonb)
on conflict do nothing;
