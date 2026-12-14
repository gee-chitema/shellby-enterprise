# SHELLBY ENTERPRISE — General Supplies & Website Services Platform

Full-stack e-commerce and business services web application for **Shellby Enterprise** (Kenya), priced strictly in **USD ($)** using integer-cents arithmetic to prevent floating-point rounding errors.

## Key Capabilities
- **General Supplies Catalogue (5 Categories, 26 Indicative Products)**: Office Stationery, Cleaning & Hygiene, Electronics & IT, Safety Equipment, and General Business Supplies.
- **Automatic Quantity & USD Cart Calculations**: Every product includes `[-]` / manual integer input / `[+]` quantity selectors capped at available stock, live item subtotals, automatic cart subtotal, delivery fee, configurable tax, and grand total in USD.
- **Website Development Services**: Starter Website (From $100), Business Website (From $200), and E-Commerce Website (From $400) with customizable package requirements and custom quotation intake.
- **Secure Customer Accounts & Order History**: Registration, login, profile & delivery address management, and itemized order tracking (`Pending confirmation`, `Awaiting payment`, `Payment verification`, `Processing`, `Completed`, `Cancelled`).
- **Checkout & Payment Verification**:
  - **PayPal** (`shellbyenterprise@gmail.com`): Official PayPal JS SDK + server-side REST v2 create/capture verification.
  - **KCB Bank Transfer** (`Account: 1334694141`, `SWIFT: KCBLKENX`): Reference + optional proof upload requiring administrator verification.
  - **Cryptocurrency (USDT)** (`Wallet: XKO5125cDd36d67e270B69D3969c02ECCB763c9dE61`): Disabled until an administrator configures and confirms the supported blockchain network in the Admin Dashboard, then requires TX hash + admin verification.
- **Authorized Admin Dashboard**: Manage orders, verify payments, add/edit/delete products, upload/replace product photos, edit prices & stock, edit website packages, review inquiries, and configure delivery/tax/WhatsApp/crypto network settings.

---

## Local Development Setup
1. Copy `.env.example` to `.env` and customize values (set a strong `ADMIN_PASSWORD` and `SESSION_SECRET`).
2. Start the server (requires Node.js 20+, zero third-party npm packages required):
   ```bash
   npm start
   ```
3. Open `http://127.0.0.1:4173`.
   - When `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are blank, `server.mjs` uses a local server-side store (`data/local-db.json`) with `crypto.scryptSync` password hashing and HMAC-SHA256 `HttpOnly` session cookies.
   - When Supabase env vars are configured, `server.mjs` uses Supabase Auth, PostgreSQL, and Storage directly.

---

## Production Deployment (GitHub + Cloudflare Pages + Supabase + PayPal)

### Step 1: Supabase Setup
1. Create a Supabase project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** and run `supabase/schema.sql`, then run `supabase/seed.sql`.
3. Create two Storage buckets in Supabase Storage:
   - `product-images` (set **Public bucket = true**)
   - `payment-proofs` (keep **Private**)
4. Register your administrator email (`shellbyenterprise@gmail.com`) via the website's **Create Account** form, then promote that user in Supabase SQL Editor:
   ```sql
   update public.profiles set role = 'admin' where email = 'shellbyenterprise@gmail.com';
   ```

### Step 2: PayPal Sandbox / Live Setup
1. Create a REST API App in the [PayPal Developer Dashboard](https://developer.paypal.com/).
2. Copy the **Client ID** and **Secret** (Sandbox for testing, Live for production).

### Step 3: GitHub & Cloudflare Pages Deployment
1. Push this repository to GitHub (`.env`, `data/`, and `uploads/` are gitignored).
2. In **Cloudflare Dashboard -> Workers & Pages -> Create -> Pages -> Connect to Git**, select your GitHub repo.
3. Build settings:
   - **Build command**: *(leave empty — static assets + `functions/api/[[route]].js`)*
   - **Build output directory**: `.`
4. Under **Settings -> Environment variables**, add:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` *(Mark as encrypted secret)*
   - `PAYPAL_MODE` (`sandbox` or `live`)
   - `PAYPAL_CLIENT_ID`
   - `PAYPAL_SECRET` *(Mark as encrypted secret)*
5. Redeploy. Cloudflare Pages automatically serves the static frontend and routes `/api/*` through `functions/api/[[route]].js`.
