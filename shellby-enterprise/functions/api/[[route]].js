/* ==========================================================================
   SHELLBY ENTERPRISE — Cloudflare Pages Function (/api/*)
   Pure Web Standards runtime using Supabase REST/Auth/Storage & PayPal REST v2
   ========================================================================== */

const DEFAULT_SETTINGS = {
  pricing_config: { delivery_fee_cents: 0, tax_rate_bps: 0, tax_label: "Tax (0%)" },
  contact_config: { email: "shellbyenterprise@gmail.com", whatsapp_number: "", location: "Kenya" },
  payment_config: {
    paypal_email: "shellbyenterprise@gmail.com",
    bank_name: "KCB Bank",
    account_name: "Shellby Enterprise",
    account_number: "1334694141",
    swift_bic: "KCBLKENX",
    crypto_currency: "USDT",
    crypto_wallet: "XKO5125cDd36d67e270B69D3969c02ECCB763c9dE61",
    crypto_network: "",
    crypto_enabled: false,
  },
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function parseCookies(request) {
  const raw = request.headers.get("Cookie") || "";
  const out = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx > -1) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function getEnvConfig(env) {
  const supabaseUrl = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const supabaseAnonKey = String(env.SUPABASE_ANON_KEY || "");
  const supabaseServiceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || "");
  const paypalMode = env.PAYPAL_MODE === "live" ? "live" : "sandbox";
  const paypalClientId = String(env.PAYPAL_CLIENT_ID || "");
  const paypalSecret = String(env.PAYPAL_SECRET || "");
  return {
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceKey,
    supabaseReady: Boolean(supabaseUrl && supabaseAnonKey && supabaseServiceKey),
    paypalMode,
    paypalClientId,
    paypalSecret,
    paypalEnabled: Boolean(paypalClientId && paypalSecret),
  };
}

async function sbFetch(cfg, restPath, options = {}) {
  const res = await fetch(`${cfg.supabaseUrl}${restPath}`, {
    ...options,
    headers: {
      apikey: cfg.supabaseServiceKey,
      Authorization: `Bearer ${cfg.supabaseServiceKey}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { message: text };
  }
  if (!res.ok) {
    throw new Error(parsed?.msg || parsed?.message || parsed?.error_description || `Supabase error (${res.status})`);
  }
  return parsed;
}

async function getCurrentUser(request, cfg) {
  if (!cfg.supabaseReady) return null;
  const auth = request.headers.get("Authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const cookies = parseCookies(request);
  const token = bearer || cookies.sb_access_token;
  if (!token) return null;

  const res = await fetch(`${cfg.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: cfg.supabaseAnonKey, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const authUser = await res.json();
  const profiles = await sbFetch(cfg, `/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=*`);
  return profiles?.[0] || null;
}

function calcTotals(items, pricingConfig = {}) {
  let subtotalCents = 0;
  let hasPhysical = false;
  for (const it of items) {
    subtotalCents += it.subtotal_cents;
    if (it.item_type === "product") hasPhysical = true;
  }
  const deliveryFeeCents = hasPhysical ? Math.max(0, Math.round(Number(pricingConfig.delivery_fee_cents) || 0)) : 0;
  const taxRateBps = Math.max(0, Math.round(Number(pricingConfig.tax_rate_bps) || 0));
  const taxCents = Math.round((subtotalCents * taxRateBps) / 10000);
  return {
    subtotalCents,
    deliveryFeeCents,
    taxCents,
    grandTotalCents: subtotalCents + deliveryFeeCents + taxCents,
  };
}

function generateOrderNumber() {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const rand = crypto.randomUUID().slice(0, 6).toUpperCase();
  return `SE-${ymd}-${rand}`;
}

async function loadCatalog(cfg) {
  const [products, webPackages, settingsRows] = await Promise.all([
    sbFetch(cfg, "/rest/v1/products?order=created_at.asc"),
    sbFetch(cfg, "/rest/v1/web_packages?order=sort_order.asc"),
    sbFetch(cfg, "/rest/v1/site_settings?select=*"),
  ]);
  const settings = structuredClone(DEFAULT_SETTINGS);
  for (const r of settingsRows || []) settings[r.key] = r.value;
  return { products: products || [], webPackages: webPackages || [], settings };
}

function verifyItems(reqItems, products, webPackages, settings) {
  if (!Array.isArray(reqItems) || reqItems.length === 0) throw new Error("Cart is empty.");
  const verifiedItems = [];
  for (const reqItem of reqItems) {
    if (reqItem.item_type === "product") {
      const prod = products.find((p) => p.id === reqItem.item_id && p.is_active !== false);
      if (!prod) throw new Error(`Product ${reqItem.item_id} unavailable.`);
      const qty = Math.floor(Number(reqItem.quantity));
      if (!Number.isFinite(qty) || qty < 1 || qty > prod.stock_qty) {
        throw new Error(`Invalid quantity for ${prod.name} (Available stock: ${prod.stock_qty}).`);
      }
      verifiedItems.push({
        item_type: "product",
        item_id: prod.id,
        item_name: prod.name,
        unit_price_cents: prod.price_cents,
        quantity: qty,
        subtotal_cents: prod.price_cents * qty,
        custom_requirements: null,
      });
    } else if (reqItem.item_type === "web_package") {
      const pkg = webPackages.find((w) => w.id === reqItem.item_id && w.is_active !== false);
      if (!pkg) throw new Error(`Package ${reqItem.item_id} unavailable.`);
      verifiedItems.push({
        item_type: "web_package",
        item_id: pkg.id,
        item_name: pkg.name,
        unit_price_cents: pkg.starting_price_cents,
        quantity: 1,
        subtotal_cents: pkg.starting_price_cents,
        custom_requirements: reqItem.custom_requirements || null,
      });
    } else {
      throw new Error("Unsupported item type.");
    }
  }
  return { verifiedItems, totals: calcTotals(verifiedItems, settings.pricing_config) };
}

async function deductStock(cfg, verifiedItems, products) {
  for (const it of verifiedItems) {
    if (it.item_type !== "product") continue;
    const prod = products.find((p) => p.id === it.item_id);
    if (!prod) continue;
    await sbFetch(cfg, `/rest/v1/products?id=eq.${encodeURIComponent(it.item_id)}`, {
      method: "PATCH",
      body: JSON.stringify({ stock_qty: Math.max(0, prod.stock_qty - it.quantity) }),
    });
  }
}

async function getPayPalToken(cfg) {
  const base = cfg.paypalMode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
  const res = await fetch(`${base}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${cfg.paypalClientId}:${cfg.paypalSecret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error("PayPal authentication failed.");
  return { base, token: data.access_token };
}

export async function onRequest(context) {
  const { request, env } = context;
  const cfg = getEnvConfig(env);
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method;

  if (!cfg.supabaseReady) {
    return json(
      {
        error: "Backend environment variables SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY must be configured in Cloudflare Pages.",
      },
      503
    );
  }

  try {
    if (pathname === "/api/bootstrap" && method === "GET") {
      const { products, webPackages, settings } = await loadCatalog(cfg);
      return json({
        products: products.filter((p) => p.is_active !== false),
        webPackages: webPackages.filter((w) => w.is_active !== false),
        settings,
        paypal: { enabled: cfg.paypalEnabled, clientId: cfg.paypalEnabled ? cfg.paypalClientId : "", mode: cfg.paypalMode },
        backendMode: "cloudflare-supabase",
      });
    }

    if (pathname === "/api/auth/me" && method === "GET") {
      return json({ user: await getCurrentUser(request, cfg) });
    }

    if (pathname === "/api/auth/register" && method === "POST") {
      const body = await request.json();
      const full_name = String(body.full_name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const phone = String(body.phone || "").trim();
      const password = String(body.password || "");
      if (!full_name || !email || !phone || password.length < 8) {
        return json({ error: "Valid name, email, phone, and 8+ char password required." }, 400);
      }
      const res = await fetch(`${cfg.supabaseUrl}/auth/v1/signup`, {
        method: "POST",
        headers: { apikey: cfg.supabaseAnonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, data: { full_name, phone } }),
      });
      const data = await res.json();
      if (!res.ok) return json({ error: data.msg || data.error_description || "Registration failed." }, 400);
      const headers = {};
      if (data.access_token) {
        headers["Set-Cookie"] = `sb_access_token=${encodeURIComponent(data.access_token)}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=604800`;
      }
      const profiles = data.user?.id ? await sbFetch(cfg, `/rest/v1/profiles?id=eq.${encodeURIComponent(data.user.id)}`) : [];
      return json({ user: profiles?.[0] || { id: data.user?.id, full_name, email, phone, role: "customer" }, accessToken: data.access_token || null }, 201, headers);
    }

    if (pathname === "/api/auth/login" && method === "POST") {
      const body = await request.json();
      const res = await fetch(`${cfg.supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: cfg.supabaseAnonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email: String(body.email || "").trim().toLowerCase(), password: String(body.password || "") }),
      });
      const data = await res.json();
      if (!res.ok || !data.access_token) return json({ error: data.error_description || "Invalid credentials." }, 401);
      const profiles = await sbFetch(cfg, `/rest/v1/profiles?id=eq.${encodeURIComponent(data.user.id)}`);
      return json(
        { user: profiles?.[0], accessToken: data.access_token },
        200,
        { "Set-Cookie": `sb_access_token=${encodeURIComponent(data.access_token)}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=604800` }
      );
    }

    if (pathname === "/api/auth/logout" && method === "POST") {
      return json({ ok: true }, 200, { "Set-Cookie": "sb_access_token=; HttpOnly; Secure; Path=/; Max-Age=0" });
    }

    if (pathname === "/api/profile" && method === "PUT") {
      const user = await getCurrentUser(request, cfg);
      if (!user) return json({ error: "Unauthorized" }, 401);
      const body = await request.json();
      const updated = await sbFetch(cfg, `/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          full_name: String(body.full_name || user.full_name).trim(),
          phone: String(body.phone || "").trim(),
          company: String(body.company || "").trim(),
          delivery_location: String(body.delivery_location || "").trim(),
          delivery_address: String(body.delivery_address || "").trim(),
          updated_at: new Date().toISOString(),
        }),
      });
      return json({ user: updated[0] });
    }

    if (pathname === "/api/orders/mine" && method === "GET") {
      const user = await getCurrentUser(request, cfg);
      if (!user) return json({ error: "Unauthorized" }, 401);
      const orders = await sbFetch(cfg, `/rest/v1/orders?user_id=eq.${encodeURIComponent(user.id)}&order=created_at.desc`);
      const withItems = await Promise.all(
        (orders || []).map(async (o) => ({
          ...o,
          items: await sbFetch(cfg, `/rest/v1/order_items?order_id=eq.${encodeURIComponent(o.id)}`),
        }))
      );
      return json({ orders: withItems });
    }

    if (pathname === "/api/orders" && method === "POST") {
      const user = await getCurrentUser(request, cfg);
      const body = await request.json();
      const { products, webPackages, settings } = await loadCatalog(cfg);
      const { verifiedItems, totals } = verifyItems(body.items, products, webPackages, settings);

      const methodChoice = body.payment_method;
      if (methodChoice !== "Bank Transfer" && methodChoice !== "Crypto") {
        return json({ error: "PayPal orders require PayPal Checkout capture." }, 400);
      }
      if (methodChoice === "Crypto" && (!settings.payment_config?.crypto_enabled || !settings.payment_config?.crypto_network)) {
        return json({ error: "Cryptocurrency network is not confirmed by admin." }, 400);
      }

      const inserted = await sbFetch(cfg, "/rest/v1/orders", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          order_number: generateOrderNumber(),
          user_id: user?.id || null,
          customer_name: String(body.customer_name || "").trim(),
          customer_email: String(body.customer_email || "").trim(),
          customer_phone: String(body.customer_phone || "").trim(),
          delivery_location: String(body.delivery_location || "").trim(),
          delivery_address: String(body.delivery_address || "").trim(),
          order_instructions: String(body.order_instructions || "").trim(),
          subtotal_cents: totals.subtotalCents,
          delivery_fee_cents: totals.deliveryFeeCents,
          tax_cents: totals.taxCents,
          total_cents: totals.grandTotalCents,
          payment_method: methodChoice,
          payment_status: "Pending Verification",
          payment_reference: String(body.payment_reference || "").trim(),
          payment_proof_url: String(body.payment_proof_url || "").trim(),
          crypto_network: methodChoice === "Crypto" ? settings.payment_config.crypto_network : "",
          order_status: "Payment verification",
        }),
      });
      const order = inserted[0];
      const items = await sbFetch(cfg, "/rest/v1/order_items", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(verifiedItems.map((it) => ({ ...it, order_id: order.id }))),
      });
      await deductStock(cfg, verifiedItems, products);
      return json({ order: { ...order, items } }, 201);
    }

    if (pathname === "/api/paypal/create-order" && method === "POST") {
      if (!cfg.paypalEnabled) return json({ error: "PayPal not configured." }, 503);
      const body = await request.json();
      const { products, webPackages, settings } = await loadCatalog(cfg);
      const { totals } = verifyItems(body.items, products, webPackages, settings);
      const { base, token } = await getPayPalToken(cfg);
      const ppRes = await fetch(`${base}/v2/checkout/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{ amount: { currency_code: "USD", value: (totals.grandTotalCents / 100).toFixed(2) } }],
        }),
      });
      const ppData = await ppRes.json();
      if (!ppRes.ok || !ppData.id) return json({ error: "PayPal create order failed." }, 502);
      return json({ paypalOrderId: ppData.id });
    }

    if (pathname === "/api/paypal/capture-order" && method === "POST") {
      if (!cfg.paypalEnabled) return json({ error: "PayPal not configured." }, 503);
      const user = await getCurrentUser(request, cfg);
      const body = await request.json();
      const { products, webPackages, settings } = await loadCatalog(cfg);
      const { verifiedItems, totals } = verifyItems(body.items, products, webPackages, settings);
      const { base, token } = await getPayPalToken(cfg);
      const capRes = await fetch(`${base}/v2/checkout/orders/${encodeURIComponent(body.paypalOrderId)}/capture`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      });
      const capData = await capRes.json();
      const capture = capData.purchase_units?.[0]?.payments?.captures?.[0];
      const capCents = Math.round(Number(capture?.amount?.value || 0) * 100);
      if (!capRes.ok || capData.status !== "COMPLETED" || capCents !== totals.grandTotalCents) {
        return json({ error: "PayPal capture verification failed." }, 400);
      }
      const inserted = await sbFetch(cfg, "/rest/v1/orders", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          order_number: generateOrderNumber(),
          user_id: user?.id || null,
          customer_name: String(body.customer_name || "").trim(),
          customer_email: String(body.customer_email || "").trim(),
          customer_phone: String(body.customer_phone || "").trim(),
          delivery_location: String(body.delivery_location || "").trim(),
          delivery_address: String(body.delivery_address || "").trim(),
          order_instructions: String(body.order_instructions || "").trim(),
          subtotal_cents: totals.subtotalCents,
          delivery_fee_cents: totals.deliveryFeeCents,
          tax_cents: totals.taxCents,
          total_cents: totals.grandTotalCents,
          payment_method: "PayPal",
          payment_status: "Verified (PayPal)",
          payment_reference: capture.id,
          paypal_order_id: body.paypalOrderId,
          paypal_capture_id: capture.id,
          order_status: "Processing",
        }),
      });
      const order = inserted[0];
      const items = await sbFetch(cfg, "/rest/v1/order_items", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(verifiedItems.map((it) => ({ ...it, order_id: order.id }))),
      });
      await deductStock(cfg, verifiedItems, products);
      return json({ order: { ...order, items } }, 201);
    }

    if (pathname === "/api/inquiries" && method === "POST") {
      const body = await request.json();
      const inserted = await sbFetch(cfg, "/rest/v1/inquiries", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          inquiry_type: body.inquiry_type || "contact",
          full_name: String(body.full_name || "").trim(),
          email: String(body.email || "").trim(),
          phone: String(body.phone || "").trim(),
          company: String(body.company || "").trim(),
          subject: String(body.subject || "").trim(),
          message: String(body.message || "").trim(),
          details: body.details || {},
          status: "New",
        }),
      });
      return json({ inquiry: inserted[0] }, 201);
    }

    if (pathname === "/api/upload" && method === "POST") {
      const body = await request.json();
      const folder = body.folder === "products" ? "products" : "proofs";
      if (folder === "products") {
        const user = await getCurrentUser(request, cfg);
        if (!user || user.role !== "admin") return json({ error: "Forbidden" }, 403);
      }
      const match = String(body.dataUrl || "").match(/^data:([\w/+.-]+);base64,(.+)$/);
      if (!match) return json({ error: "Invalid data URL" }, 400);
      const mime = match[1];
      const bin = Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0));
      const bucket = folder === "products" ? "product-images" : "payment-proofs";
      const fileName = `${folder}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const upRes = await fetch(`${cfg.supabaseUrl}/storage/v1/object/${bucket}/${fileName}`, {
        method: "POST",
        headers: { apikey: cfg.supabaseServiceKey, Authorization: `Bearer ${cfg.supabaseServiceKey}`, "Content-Type": mime },
        body: bin,
      });
      if (!upRes.ok) return json({ error: "Upload failed." }, 502);
      return json({ url: `${cfg.supabaseUrl}/storage/v1/object/public/${bucket}/${fileName}` }, 201);
    }

    if (pathname.startsWith("/api/admin/")) {
      const user = await getCurrentUser(request, cfg);
      if (!user || user.role !== "admin") return json({ error: "Forbidden: Admin required" }, 403);

      if (pathname === "/api/admin/overview" && method === "GET") {
        const [orders, products, webPackages, customers, inquiries] = await Promise.all([
          sbFetch(cfg, "/rest/v1/orders?order=created_at.desc"),
          sbFetch(cfg, "/rest/v1/products?order=created_at.asc"),
          sbFetch(cfg, "/rest/v1/web_packages?order=sort_order.asc"),
          sbFetch(cfg, "/rest/v1/profiles?order=created_at.desc"),
          sbFetch(cfg, "/rest/v1/inquiries?order=created_at.desc"),
        ]);
        const ordersWithItems = await Promise.all(
          (orders || []).map(async (o) => ({ ...o, items: await sbFetch(cfg, `/rest/v1/order_items?order_id=eq.${encodeURIComponent(o.id)}`) }))
        );
        return json({ orders: ordersWithItems, products, webPackages, customers, inquiries });
      }

      if (pathname === "/api/admin/products" && method === "POST") {
        const body = await request.json();
        const record = {
          id: body.id || `prod-${crypto.randomUUID().slice(0, 8)}`,
          sku: body.sku,
          name: body.name,
          category: body.category,
          description: body.description,
          unit_label: body.unit_label || "Unit",
          price_cents: Math.max(0, Math.round(Number(body.price_cents) || 0)),
          stock_qty: Math.max(0, Math.floor(Number(body.stock_qty) || 0)),
          image_url: body.image_url,
          featured: Boolean(body.featured),
          is_active: body.is_active !== false,
        };
        const saved = await sbFetch(cfg, "/rest/v1/products?on_conflict=id", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify(record),
        });
        return json({ product: saved[0] });
      }

      if (pathname.startsWith("/api/admin/products/") && method === "DELETE") {
        const id = decodeURIComponent(pathname.replace("/api/admin/products/", ""));
        await sbFetch(cfg, `/rest/v1/products?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
        return json({ ok: true });
      }

      if (pathname === "/api/admin/packages" && method === "POST") {
        const body = await request.json();
        const updated = await sbFetch(cfg, `/rest/v1/web_packages?id=eq.${encodeURIComponent(body.id)}`, {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            name: body.name,
            starting_price_cents: Math.max(0, Math.round(Number(body.starting_price_cents) || 0)),
            turnaround: body.turnaround,
            summary: body.summary,
            features: body.features,
          }),
        });
        return json({ package: updated[0] });
      }

      if (pathname.startsWith("/api/admin/orders/") && method === "PATCH") {
        const id = decodeURIComponent(pathname.replace("/api/admin/orders/", ""));
        const body = await request.json();
        const updated = await sbFetch(cfg, `/rest/v1/orders?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }),
        });
        return json({ order: updated[0] });
      }

      if (pathname === "/api/admin/settings" && method === "PUT") {
        const body = await request.json();
        for (const key of ["pricing_config", "contact_config", "payment_config"]) {
          if (body[key]) {
            await sbFetch(cfg, "/rest/v1/site_settings?on_conflict=key", {
              method: "POST",
              headers: { Prefer: "resolution=merge-duplicates" },
              body: JSON.stringify({ key, value: body[key], updated_at: new Date().toISOString() }),
            });
          }
        }
        return json({ ok: true });
      }

      if (pathname.startsWith("/api/admin/inquiries/") && method === "PATCH") {
        const id = decodeURIComponent(pathname.replace("/api/admin/inquiries/", ""));
        const body = await request.json();
        await sbFetch(cfg, `/rest/v1/inquiries?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: body.status }),
        });
        return json({ ok: true });
      }
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    return json({ error: err.message || "Internal server error" }, 500);
  }
}
