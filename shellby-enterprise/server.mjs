/* ==========================================================================
   SHELLBY ENTERPRISE — Local Full-Stack Server (Node.js)
   - Serves static HTML/CSS/JS/Assets
   - Runs /api/* routes with real server-side scrypt password hashing & HMAC sessions
   - Integrates with Supabase & PayPal REST API v2 when env vars are configured
   ========================================================================== */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { SEED_PRODUCTS, SEED_WEB_PACKAGES, DEFAULT_SETTINGS } from "./js/catalog-data.js";
import { calcCartTotals, calcItemSubtotalCents } from "./js/money.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env file if present
function loadDotEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}
loadDotEnv();

const PORT = Number(process.env.PORT || 4173);
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const USE_SUPABASE = Boolean(
  SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    SUPABASE_SERVICE_ROLE_KEY &&
    !SUPABASE_URL.includes("your-project-ref")
);

const PAYPAL_MODE = process.env.PAYPAL_MODE === "live" ? "live" : "sandbox";
const PAYPAL_CLIENT_ID = process.env.PAYPAL_CLIENT_ID || "";
const PAYPAL_SECRET = process.env.PAYPAL_SECRET || "";
const PAYPAL_ENABLED = Boolean(
  PAYPAL_CLIENT_ID &&
    PAYPAL_SECRET &&
    !PAYPAL_CLIENT_ID.includes("your-paypal")
);

const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "local-db.json");
const UPLOADS_DIR = path.join(__dirname, "uploads");

// ============================================================================
// Password Hashing (scrypt) & Signed Session Cookies
// ============================================================================
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, key] = String(stored || "").split(":");
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function signSessionToken(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || !token.includes(".")) return null;
  const [encoded, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const raw = req.headers.cookie || "";
  const out = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx > -1) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

// ============================================================================
// Local JSON Store (when Supabase env vars are not configured)
// ============================================================================
function ensureLocalDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

  if (!fs.existsSync(DB_FILE)) {
    const settings = structuredClone(DEFAULT_SETTINGS);
    if (process.env.WHATSAPP_NUMBER) settings.contact_config.whatsapp_number = process.env.WHATSAPP_NUMBER;
    if (process.env.CRYPTO_NETWORK) settings.payment_config.crypto_network = process.env.CRYPTO_NETWORK;
    if (process.env.CRYPTO_ENABLED === "true" && settings.payment_config.crypto_network) {
      settings.payment_config.crypto_enabled = true;
    }
    if (process.env.DEFAULT_DELIVERY_FEE_CENTS) {
      settings.pricing_config.delivery_fee_cents = Math.max(0, Number(process.env.DEFAULT_DELIVERY_FEE_CENTS) || 0);
    }
    if (process.env.DEFAULT_TAX_RATE_BPS) {
      const bps = Math.max(0, Number(process.env.DEFAULT_TAX_RATE_BPS) || 0);
      settings.pricing_config.tax_rate_bps = bps;
      settings.pricing_config.tax_label = `Tax (${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%)`;
    }

    const adminEmail = (process.env.ADMIN_EMAIL || "shellbyenterprise@gmail.com").toLowerCase();
    const adminPass = process.env.ADMIN_PASSWORD || "ShellbyAdmin#2026";
    const adminName = process.env.ADMIN_FULL_NAME || "Shellby Administrator";

    const initial = {
      users: [
        {
          id: crypto.randomUUID(),
          full_name: adminName,
          email: adminEmail,
          phone: "",
          company: "Shellby Enterprise",
          delivery_location: "Kenya",
          delivery_address: "",
          role: "admin",
          password_hash: hashPassword(adminPass),
          created_at: new Date().toISOString(),
        },
      ],
      products: structuredClone(SEED_PRODUCTS),
      webPackages: structuredClone(SEED_WEB_PACKAGES),
      settings,
      orders: [],
      inquiries: [],
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
  }
}

function readLocalDb() {
  ensureLocalDb();
  return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
}

function writeLocalDb(db) {
  ensureLocalDb();
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function sanitizeUser(u) {
  if (!u) return null;
  const { password_hash, ...safe } = u;
  return safe;
}

// ============================================================================
// Supabase REST Helpers (when USE_SUPABASE is true)
// ============================================================================
async function sbFetch(restPath, options = {}) {
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };
  const res = await fetch(`${SUPABASE_URL}${restPath}`, { ...options, headers });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { message: text };
  }
  if (!res.ok) {
    throw new Error(json?.msg || json?.message || json?.error_description || `Supabase error (${res.status})`);
  }
  return json;
}

async function getCurrentUser(req) {
  const cookies = parseCookies(req);
  const authHeader = req.headers.authorization || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  if (USE_SUPABASE) {
    const token = bearer || cookies.sb_access_token;
    if (!token) return null;
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      const authUser = await res.json();
      const profiles = await sbFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=*`);
      return profiles?.[0] || null;
    } catch {
      return null;
    }
  }

  const token = bearer || cookies.shellby_session;
  const payload = verifySessionToken(token);
  if (!payload?.userId) return null;
  const db = readLocalDb();
  return sanitizeUser(db.users.find((u) => u.id === payload.userId)) || null;
}

// ============================================================================
// PayPal REST API v2 Helpers (Server-Side Authoritative Verification)
// ============================================================================
function getPayPalBaseUrl() {
  return PAYPAL_MODE === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
}

async function getPayPalAccessToken() {
  const auth = Buffer.from(`${PAYPAL_CLIENT_ID}:${PAYPAL_SECRET}`).toString("base64");
  const res = await fetch(`${getPayPalBaseUrl()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || "Failed to authenticate with PayPal API.");
  }
  return data.access_token;
}

// ============================================================================
// Authoritative Server-Side Order Pricing & Creation
// ============================================================================
async function loadCatalogAndSettings() {
  if (USE_SUPABASE) {
    const [products, webPackages, settingsRows] = await Promise.all([
      sbFetch("/rest/v1/products?order=created_at.asc"),
      sbFetch("/rest/v1/web_packages?order=sort_order.asc"),
      sbFetch("/rest/v1/site_settings?select=*"),
    ]);
    const settings = structuredClone(DEFAULT_SETTINGS);
    for (const row of settingsRows || []) {
      settings[row.key] = row.value;
    }
    return { products: products || [], webPackages: webPackages || [], settings };
  }
  const db = readLocalDb();
  return { products: db.products, webPackages: db.webPackages, settings: db.settings };
}

function buildVerifiedOrderComputation(requestedItems, products, webPackages, settings) {
  if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
    throw new Error("Your order must contain at least one product or website package.");
  }

  const verifiedItems = [];
  for (const reqItem of requestedItems) {
    if (reqItem.item_type === "product") {
      const prod = products.find((p) => p.id === reqItem.item_id && p.is_active !== false);
      if (!prod) throw new Error(`Product "${reqItem.item_id}" is no longer available.`);
      const qty = Math.floor(Number(reqItem.quantity));
      if (!Number.isFinite(qty) || qty < 1) throw new Error(`Invalid quantity for ${prod.name}.`);
      if (qty > prod.stock_qty) {
        throw new Error(`Requested quantity (${qty}) for ${prod.name} exceeds available stock (${prod.stock_qty}).`);
      }
      verifiedItems.push({
        item_type: "product",
        item_id: prod.id,
        item_name: prod.name,
        unit_price_cents: prod.price_cents,
        quantity: qty,
        subtotal_cents: calcItemSubtotalCents(prod.price_cents, qty),
        custom_requirements: null,
      });
    } else if (reqItem.item_type === "web_package") {
      const pkg = webPackages.find((w) => w.id === reqItem.item_id && w.is_active !== false);
      if (!pkg) throw new Error(`Website package "${reqItem.item_id}" is unavailable.`);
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
      throw new Error("Unsupported item type in cart.");
    }
  }

  const totals = calcCartTotals(
    verifiedItems.map((i) => ({
      itemType: i.item_type,
      unitPriceCents: i.unit_price_cents,
      quantity: i.quantity,
    })),
    settings.pricing_config
  );

  return { verifiedItems, totals };
}

function generateOrderNumber() {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `SE-${ymd}-${rand}`;
}

async function persistOrder(orderData, verifiedItems) {
  if (USE_SUPABASE) {
    const insertedOrders = await sbFetch("/rest/v1/orders", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(orderData),
    });
    const order = insertedOrders[0];
    const itemsRows = verifiedItems.map((it) => ({ ...it, order_id: order.id }));
    const insertedItems = await sbFetch("/rest/v1/order_items", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(itemsRows),
    });
    // Deduct stock for products
    for (const it of verifiedItems) {
      if (it.item_type === "product") {
        const prods = await sbFetch(`/rest/v1/products?id=eq.${encodeURIComponent(it.item_id)}`);
        const cur = prods?.[0];
        if (cur) {
          await sbFetch(`/rest/v1/products?id=eq.${encodeURIComponent(it.item_id)}`, {
            method: "PATCH",
            body: JSON.stringify({ stock_qty: Math.max(0, cur.stock_qty - it.quantity) }),
          });
        }
      }
    }
    return { ...order, items: insertedItems };
  }

  const db = readLocalDb();
  const fullOrder = {
    id: crypto.randomUUID(),
    ...orderData,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    items: verifiedItems.map((it) => ({ id: crypto.randomUUID(), ...it })),
  };
  for (const it of verifiedItems) {
    if (it.item_type === "product") {
      const p = db.products.find((x) => x.id === it.item_id);
      if (p) p.stock_qty = Math.max(0, p.stock_qty - it.quantity);
    }
  }
  db.orders.unshift(fullOrder);
  writeLocalDb(db);
  return fullOrder;
}

// ============================================================================
// HTTP Body & Response Helpers
// ============================================================================
function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req, maxBytes = 6 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Request payload too large.");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

// ============================================================================
// API Router
// ============================================================================
async function handleApiRequest(req, res, pathname) {
  const method = req.method || "GET";

  try {
    // 1. Bootstrap storefront data
    if (pathname === "/api/bootstrap" && method === "GET") {
      const { products, webPackages, settings } = await loadCatalogAndSettings();
      return sendJson(res, 200, {
        products: products.filter((p) => p.is_active !== false),
        webPackages: webPackages.filter((w) => w.is_active !== false),
        settings,
        paypal: {
          enabled: PAYPAL_ENABLED,
          clientId: PAYPAL_ENABLED ? PAYPAL_CLIENT_ID : "",
          mode: PAYPAL_MODE,
        },
        backendMode: USE_SUPABASE ? "supabase" : "local-server",
      });
    }

    // 2. Auth: Current Session
    if (pathname === "/api/auth/me" && method === "GET") {
      const user = await getCurrentUser(req);
      return sendJson(res, 200, { user });
    }

    // 3. Auth: Register
    if (pathname === "/api/auth/register" && method === "POST") {
      const body = await readJsonBody(req);
      const full_name = String(body.full_name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const phone = String(body.phone || "").trim();
      const password = String(body.password || "");

      if (!full_name || !email || !email.includes("@") || !phone) {
        return sendJson(res, 400, { error: "Full name, valid email, and phone number are required." });
      }
      if (password.length < 8) {
        return sendJson(res, 400, { error: "Password must be at least 8 characters." });
      }

      if (USE_SUPABASE) {
        const regRes = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
          method: "POST",
          headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ email, password, data: { full_name, phone } }),
        });
        const regData = await regRes.json();
        if (!regRes.ok) {
          return sendJson(res, 400, { error: regData.msg || regData.error_description || "Registration failed." });
        }
        const userId = regData.user?.id;
        if (userId) {
          await sbFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
            method: "PATCH",
            body: JSON.stringify({ full_name, phone }),
          }).catch(() => {});
        }
        const profiles = userId ? await sbFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`) : [];
        const headers = {};
        if (regData.access_token) {
          headers["Set-Cookie"] = `sb_access_token=${encodeURIComponent(regData.access_token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800`;
        }
        return sendJson(res, 201, { user: profiles?.[0] || { id: userId, full_name, email, phone, role: "customer" }, accessToken: regData.access_token || null }, headers);
      }

      const db = readLocalDb();
      if (db.users.some((u) => u.email.toLowerCase() === email)) {
        return sendJson(res, 409, { error: "An account with this email already exists." });
      }
      const user = {
        id: crypto.randomUUID(),
        full_name,
        email,
        phone,
        company: "",
        delivery_location: "",
        delivery_address: "",
        role: "customer",
        password_hash: hashPassword(password),
        created_at: new Date().toISOString(),
      };
      db.users.push(user);
      writeLocalDb(db);
      const token = signSessionToken({ userId: user.id, role: user.role, exp: Date.now() + 7 * 86400 * 1000 });
      return sendJson(
        res,
        201,
        { user: sanitizeUser(user) },
        { "Set-Cookie": `shellby_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800` }
      );
    }

    // 4. Auth: Login
    if (pathname === "/api/auth/login" && method === "POST") {
      const body = await readJsonBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      if (!email || !password) return sendJson(res, 400, { error: "Email and password are required." });

      if (USE_SUPABASE) {
        const authRes = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
          method: "POST",
          headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const authData = await authRes.json();
        if (!authRes.ok || !authData.access_token) {
          return sendJson(res, 401, { error: authData.error_description || "Invalid email or password." });
        }
        const profiles = await sbFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(authData.user.id)}`);
        return sendJson(
          res,
          200,
          { user: profiles?.[0], accessToken: authData.access_token },
          { "Set-Cookie": `sb_access_token=${encodeURIComponent(authData.access_token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800` }
        );
      }

      const db = readLocalDb();
      const user = db.users.find((u) => u.email.toLowerCase() === email);
      if (!user || !verifyPassword(password, user.password_hash)) {
        return sendJson(res, 401, { error: "Invalid email or password." });
      }
      const token = signSessionToken({ userId: user.id, role: user.role, exp: Date.now() + 7 * 86400 * 1000 });
      return sendJson(
        res,
        200,
        { user: sanitizeUser(user) },
        { "Set-Cookie": `shellby_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800` }
      );
    }

    // 5. Auth: Logout
    if (pathname === "/api/auth/logout" && method === "POST") {
      return sendJson(
        res,
        200,
        { ok: true },
        {
          "Set-Cookie": [
            "shellby_session=; HttpOnly; Path=/; Max-Age=0",
            "sb_access_token=; HttpOnly; Path=/; Max-Age=0",
          ],
        }
      );
    }

    // 6. Customer Profile Update
    if (pathname === "/api/profile" && method === "PUT") {
      const user = await getCurrentUser(req);
      if (!user) return sendJson(res, 401, { error: "Authentication required." });
      const body = await readJsonBody(req);
      const patch = {
        full_name: String(body.full_name || user.full_name).trim(),
        phone: String(body.phone || "").trim(),
        company: String(body.company || "").trim(),
        delivery_location: String(body.delivery_location || "").trim(),
        delivery_address: String(body.delivery_address || "").trim(),
      };

      if (USE_SUPABASE) {
        const updated = await sbFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}`, {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
        });
        return sendJson(res, 200, { user: updated[0] });
      }

      const db = readLocalDb();
      const target = db.users.find((u) => u.id === user.id);
      Object.assign(target, patch);
      writeLocalDb(db);
      return sendJson(res, 200, { user: sanitizeUser(target) });
    }

    // 7. Customer Order History
    if (pathname === "/api/orders/mine" && method === "GET") {
      const user = await getCurrentUser(req);
      if (!user) return sendJson(res, 401, { error: "Authentication required." });

      if (USE_SUPABASE) {
        const orders = await sbFetch(
          `/rest/v1/orders?user_id=eq.${encodeURIComponent(user.id)}&order=created_at.desc`
        );
        const withItems = await Promise.all(
          (orders || []).map(async (o) => ({
            ...o,
            items: await sbFetch(`/rest/v1/order_items?order_id=eq.${encodeURIComponent(o.id)}`),
          }))
        );
        return sendJson(res, 200, { orders: withItems });
      }

      const db = readLocalDb();
      const orders = db.orders.filter(
        (o) => o.user_id === user.id || o.customer_email.toLowerCase() === user.email.toLowerCase()
      );
      return sendJson(res, 200, { orders });
    }

    // 8. Create Manual / Bank Transfer / Crypto Order
    if (pathname === "/api/orders" && method === "POST") {
      const user = await getCurrentUser(req);
      const body = await readJsonBody(req);
      const { products, webPackages, settings } = await loadCatalogAndSettings();
      const { verifiedItems, totals } = buildVerifiedOrderComputation(body.items, products, webPackages, settings);

      const methodChoice = body.payment_method;
      if (methodChoice !== "Bank Transfer" && methodChoice !== "Crypto") {
        return sendJson(res, 400, { error: "PayPal orders must be verified through PayPal Checkout capture." });
      }

      if (methodChoice === "Crypto") {
        const payCfg = settings.payment_config || {};
        if (!payCfg.crypto_enabled || !payCfg.crypto_network) {
          return sendJson(res, 400, { error: "Cryptocurrency network is not confirmed by an administrator." });
        }
        if (!String(body.payment_reference || "").trim()) {
          return sendJson(res, 400, { error: "USDT transaction hash is required." });
        }
      }

      if (methodChoice === "Bank Transfer" && !String(body.payment_reference || "").trim()) {
        return sendJson(res, 400, { error: "Bank payment reference is required." });
      }

      const orderRecord = {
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
        paypal_order_id: "",
        paypal_capture_id: "",
        order_status: "Payment verification",
      };

      const saved = await persistOrder(orderRecord, verifiedItems);
      return sendJson(res, 201, { order: saved });
    }

    // 9. PayPal Create Order (Server-Side Authoritative Amount)
    if (pathname === "/api/paypal/create-order" && method === "POST") {
      if (!PAYPAL_ENABLED) {
        return sendJson(res, 503, { error: "PayPal credentials are not configured on the server." });
      }
      const body = await readJsonBody(req);
      const { products, webPackages, settings } = await loadCatalogAndSettings();
      const { totals } = buildVerifiedOrderComputation(body.items, products, webPackages, settings);
      const accessToken = await getPayPalAccessToken();

      const ppRes = await fetch(`${getPayPalBaseUrl()}/v2/checkout/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [
            {
              description: "Shellby Enterprise Order (USD)",
              amount: {
                currency_code: "USD",
                value: (totals.grandTotalCents / 100).toFixed(2),
              },
            },
          ],
        }),
      });
      const ppData = await ppRes.json();
      if (!ppRes.ok || !ppData.id) {
        return sendJson(res, 502, { error: ppData.message || "Unable to create PayPal order." });
      }
      return sendJson(res, 200, { paypalOrderId: ppData.id });
    }

    // 10. PayPal Capture & Verify Order Server-Side
    if (pathname === "/api/paypal/capture-order" && method === "POST") {
      if (!PAYPAL_ENABLED) {
        return sendJson(res, 503, { error: "PayPal credentials are not configured on the server." });
      }
      const user = await getCurrentUser(req);
      const body = await readJsonBody(req);
      const paypalOrderId = String(body.paypalOrderId || "").trim();
      if (!paypalOrderId) return sendJson(res, 400, { error: "Missing paypalOrderId." });

      const { products, webPackages, settings } = await loadCatalogAndSettings();
      const { verifiedItems, totals } = buildVerifiedOrderComputation(body.items, products, webPackages, settings);
      const accessToken = await getPayPalAccessToken();

      const capRes = await fetch(
        `${getPayPalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
        }
      );
      const capData = await capRes.json();
      if (!capRes.ok || capData.status !== "COMPLETED") {
        return sendJson(res, 400, { error: "PayPal capture was not completed." });
      }

      const capture = capData.purchase_units?.[0]?.payments?.captures?.[0];
      const capturedCents = Math.round(Number(capture?.amount?.value || 0) * 100);
      if (capture?.amount?.currency_code !== "USD" || capturedCents !== totals.grandTotalCents) {
        return sendJson(res, 400, { error: "Captured PayPal amount does not match server order total." });
      }

      const saved = await persistOrder(
        {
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
          payment_proof_url: "",
          crypto_network: "",
          paypal_order_id: paypalOrderId,
          paypal_capture_id: capture.id,
          order_status: "Processing",
        },
        verifiedItems
      );
      return sendJson(res, 201, { order: saved });
    }

    // 11. Inquiries & Custom Web Quotes
    if (pathname === "/api/inquiries" && method === "POST") {
      const body = await readJsonBody(req);
      const full_name = String(body.full_name || "").trim();
      const email = String(body.email || "").trim();
      const message = String(body.message || "").trim();
      if (!full_name || !email || !email.includes("@") || !message) {
        return sendJson(res, 400, { error: "Name, valid email, and message are required." });
      }

      const row = {
        inquiry_type: body.inquiry_type || "contact",
        full_name,
        email,
        phone: String(body.phone || "").trim(),
        company: String(body.company || "").trim(),
        subject: String(body.subject || "").trim(),
        message,
        details: body.details || {},
        status: "New",
      };

      if (USE_SUPABASE) {
        const inserted = await sbFetch("/rest/v1/inquiries", {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify(row),
        });
        return sendJson(res, 201, { inquiry: inserted[0] });
      }

      const db = readLocalDb();
      const saved = { id: crypto.randomUUID(), ...row, created_at: new Date().toISOString() };
      db.inquiries.unshift(saved);
      writeLocalDb(db);
      return sendJson(res, 201, { inquiry: saved });
    }

    // 12. File Upload (Payment Proofs or Admin Product Photos)
    if (pathname === "/api/upload" && method === "POST") {
      const body = await readJsonBody(req, 8 * 1024 * 1024);
      const folder = body.folder === "products" ? "products" : "proofs";
      if (folder === "products") {
        const user = await getCurrentUser(req);
        if (!user || user.role !== "admin") {
          return sendJson(res, 403, { error: "Administrator permission required to upload product images." });
        }
      }
      const dataUrl = String(body.dataUrl || "");
      const match = dataUrl.match(/^data:([\w/+.-]+);base64,(.+)$/);
      if (!match) return sendJson(res, 400, { error: "Invalid file upload payload." });

      const mime = match[1];
      const buffer = Buffer.from(match[2], "base64");
      const extMap = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/svg+xml": "svg", "application/pdf": "pdf" };
      const ext = extMap[mime] || "bin";
      const fileName = `${folder}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${ext}`;

      if (USE_SUPABASE) {
        const bucket = folder === "products" ? "product-images" : "payment-proofs";
        const upRes = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${fileName}`, {
          method: "POST",
          headers: {
            apikey: SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
            "Content-Type": mime,
          },
          body: buffer,
        });
        if (!upRes.ok) {
          return sendJson(res, 502, { error: "Failed to upload file to Supabase Storage." });
        }
        return sendJson(res, 201, { url: `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${fileName}` });
      }

      ensureLocalDb();
      const targetPath = path.join(UPLOADS_DIR, fileName);
      fs.writeFileSync(targetPath, buffer);
      return sendJson(res, 201, { url: `/uploads/${fileName}` });
    }

    // ========================================================================
    // 13. Strictly Protected Administrator Endpoints
    // ========================================================================
    if (pathname.startsWith("/api/admin/")) {
      const user = await getCurrentUser(req);
      if (!user || user.role !== "admin") {
        return sendJson(res, 403, { error: "Forbidden: Administrator privileges required." });
      }

      if (pathname === "/api/admin/overview" && method === "GET") {
        if (USE_SUPABASE) {
          const [orders, products, webPackages, customers, inquiries] = await Promise.all([
            sbFetch("/rest/v1/orders?order=created_at.desc"),
            sbFetch("/rest/v1/products?order=created_at.asc"),
            sbFetch("/rest/v1/web_packages?order=sort_order.asc"),
            sbFetch("/rest/v1/profiles?order=created_at.desc"),
            sbFetch("/rest/v1/inquiries?order=created_at.desc"),
          ]);
          const ordersWithItems = await Promise.all(
            (orders || []).map(async (o) => ({
              ...o,
              items: await sbFetch(`/rest/v1/order_items?order_id=eq.${encodeURIComponent(o.id)}`),
            }))
          );
          return sendJson(res, 200, { orders: ordersWithItems, products, webPackages, customers, inquiries });
        }

        const db = readLocalDb();
        return sendJson(res, 200, {
          orders: db.orders,
          products: db.products,
          webPackages: db.webPackages,
          customers: db.users.map(sanitizeUser),
          inquiries: db.inquiries,
        });
      }

      if (pathname === "/api/admin/products" && method === "POST") {
        const body = await readJsonBody(req);
        const prodId = body.id || `prod-${crypto.randomBytes(4).toString("hex")}`;
        const record = {
          id: prodId,
          sku: String(body.sku || "").trim(),
          name: String(body.name || "").trim(),
          category: body.category,
          description: String(body.description || "").trim(),
          unit_label: String(body.unit_label || "Unit").trim(),
          price_cents: Math.max(0, Math.round(Number(body.price_cents) || 0)),
          stock_qty: Math.max(0, Math.floor(Number(body.stock_qty) || 0)),
          image_url: String(body.image_url || "assets/sup-office.jpg").trim(),
          featured: Boolean(body.featured),
          is_active: body.is_active !== false,
        };

        if (USE_SUPABASE) {
          const saved = await sbFetch("/rest/v1/products?on_conflict=id", {
            method: "POST",
            headers: { Prefer: "resolution=merge-duplicates,return=representation" },
            body: JSON.stringify(record),
          });
          return sendJson(res, 200, { product: saved[0] });
        }

        const db = readLocalDb();
        const idx = db.products.findIndex((p) => p.id === prodId);
        if (idx >= 0) db.products[idx] = { ...db.products[idx], ...record };
        else db.products.push(record);
        writeLocalDb(db);
        return sendJson(res, 200, { product: record });
      }

      if (pathname.startsWith("/api/admin/products/") && method === "DELETE") {
        const prodId = decodeURIComponent(pathname.replace("/api/admin/products/", ""));
        if (USE_SUPABASE) {
          await sbFetch(`/rest/v1/products?id=eq.${encodeURIComponent(prodId)}`, { method: "DELETE" });
          return sendJson(res, 200, { ok: true });
        }
        const db = readLocalDb();
        db.products = db.products.filter((p) => p.id !== prodId);
        writeLocalDb(db);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === "/api/admin/packages" && method === "POST") {
        const body = await readJsonBody(req);
        const patch = {
          name: String(body.name || "").trim(),
          starting_price_cents: Math.max(0, Math.round(Number(body.starting_price_cents) || 0)),
          turnaround: String(body.turnaround || "").trim(),
          summary: String(body.summary || "").trim(),
          features: Array.isArray(body.features) ? body.features : [],
        };
        if (USE_SUPABASE) {
          const updated = await sbFetch(`/rest/v1/web_packages?id=eq.${encodeURIComponent(body.id)}`, {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify(patch),
          });
          return sendJson(res, 200, { package: updated[0] });
        }
        const db = readLocalDb();
        const pkg = db.webPackages.find((w) => w.id === body.id);
        if (!pkg) return sendJson(res, 404, { error: "Package not found." });
        Object.assign(pkg, patch);
        writeLocalDb(db);
        return sendJson(res, 200, { package: pkg });
      }

      if (pathname.startsWith("/api/admin/orders/") && method === "PATCH") {
        const orderId = decodeURIComponent(pathname.replace("/api/admin/orders/", ""));
        const body = await readJsonBody(req);
        const patch = {};
        if (body.order_status) patch.order_status = body.order_status;
        if (body.payment_status) patch.payment_status = body.payment_status;
        patch.updated_at = new Date().toISOString();

        if (USE_SUPABASE) {
          const updated = await sbFetch(`/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify(patch),
          });
          return sendJson(res, 200, { order: updated[0] });
        }
        const db = readLocalDb();
        const ord = db.orders.find((o) => o.id === orderId);
        if (!ord) return sendJson(res, 404, { error: "Order not found." });
        Object.assign(ord, patch);
        writeLocalDb(db);
        return sendJson(res, 200, { order: ord });
      }

      if (pathname === "/api/admin/settings" && method === "PUT") {
        const body = await readJsonBody(req);
        if (USE_SUPABASE) {
          for (const key of ["pricing_config", "contact_config", "payment_config"]) {
            if (body[key]) {
              await sbFetch("/rest/v1/site_settings?on_conflict=key", {
                method: "POST",
                headers: { Prefer: "resolution=merge-duplicates" },
                body: JSON.stringify({ key, value: body[key], updated_at: new Date().toISOString() }),
              });
            }
          }
          return sendJson(res, 200, { ok: true });
        }
        const db = readLocalDb();
        if (body.pricing_config) db.settings.pricing_config = body.pricing_config;
        if (body.contact_config) db.settings.contact_config = body.contact_config;
        if (body.payment_config) db.settings.payment_config = body.payment_config;
        writeLocalDb(db);
        return sendJson(res, 200, { settings: db.settings });
      }

      if (pathname.startsWith("/api/admin/inquiries/") && method === "PATCH") {
        const inqId = decodeURIComponent(pathname.replace("/api/admin/inquiries/", ""));
        const body = await readJsonBody(req);
        if (USE_SUPABASE) {
          await sbFetch(`/rest/v1/inquiries?id=eq.${encodeURIComponent(inqId)}`, {
            method: "PATCH",
            body: JSON.stringify({ status: body.status }),
          });
          return sendJson(res, 200, { ok: true });
        }
        const db = readLocalDb();
        const inq = db.inquiries.find((i) => i.id === inqId);
        if (inq) inq.status = body.status;
        writeLocalDb(db);
        return sendJson(res, 200, { ok: true });
      }
    }

    return sendJson(res, 404, { error: "API route not found." });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || "Internal server error" });
  }
}

// ============================================================================
// Static Asset Server
// ============================================================================
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
};

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = urlObj.pathname;

  if (pathname.startsWith("/api/")) {
    return handleApiRequest(req, res, pathname);
  }

  // Block sensitive server/config paths from static access
  if (pathname.startsWith("/data/") || pathname.startsWith("/supabase/") || pathname.startsWith("/functions/") || pathname.includes(".env") || pathname === "/server.mjs") {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  const relPath = pathname === "/" ? "/index.html" : pathname;
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(__dirname, safePath);

  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Shellby Enterprise running at http://127.0.0.1:${PORT} [Mode: ${USE_SUPABASE ? "Supabase" : "Local Server DB"}]`);
});
