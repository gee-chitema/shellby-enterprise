/* ==========================================================================
   SHELLBY ENTERPRISE — Frontend API Client
   Communicates with /api/* (Local Node Server or Cloudflare Pages Functions)
   No passwords or secret keys are ever stored in browser storage.
   ========================================================================== */

let bearerToken = null;

export function setAuthToken(token) {
  bearerToken = token || null;
}

export async function apiRequest(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (!(options.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (bearerToken) {
    headers["Authorization"] = `Bearer ${bearerToken}`;
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: "same-origin",
  });

  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || "Unexpected server response" };
  }

  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const api = {
  getBootstrap: () => apiRequest("/api/bootstrap"),
  getSession: () => apiRequest("/api/auth/me"),
  register: (payload) =>
    apiRequest("/api/auth/register", { method: "POST", body: JSON.stringify(payload) }),
  login: (payload) =>
    apiRequest("/api/auth/login", { method: "POST", body: JSON.stringify(payload) }),
  logout: () => apiRequest("/api/auth/logout", { method: "POST" }),
  updateProfile: (payload) =>
    apiRequest("/api/profile", { method: "PUT", body: JSON.stringify(payload) }),
  getMyOrders: () => apiRequest("/api/orders/mine"),
  createOrder: (payload) =>
    apiRequest("/api/orders", { method: "POST", body: JSON.stringify(payload) }),
  createPayPalOrder: (payload) =>
    apiRequest("/api/paypal/create-order", { method: "POST", body: JSON.stringify(payload) }),
  capturePayPalOrder: (payload) =>
    apiRequest("/api/paypal/capture-order", { method: "POST", body: JSON.stringify(payload) }),
  submitInquiry: (payload) =>
    apiRequest("/api/inquiries", { method: "POST", body: JSON.stringify(payload) }),
  uploadFile: async (file, folder = "uploads") => {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    return apiRequest("/api/upload", {
      method: "POST",
      body: JSON.stringify({
        filename: file.name,
        contentType: file.type,
        dataUrl: base64,
        folder,
      }),
    });
  },
  // Admin Endpoints
  adminOverview: () => apiRequest("/api/admin/overview"),
  adminSaveProduct: (payload) =>
    apiRequest("/api/admin/products", { method: "POST", body: JSON.stringify(payload) }),
  adminDeleteProduct: (id) =>
    apiRequest(`/api/admin/products/${encodeURIComponent(id)}`, { method: "DELETE" }),
  adminSavePackage: (payload) =>
    apiRequest("/api/admin/packages", { method: "POST", body: JSON.stringify(payload) }),
  adminUpdateOrder: (orderId, payload) =>
    apiRequest(`/api/admin/orders/${encodeURIComponent(orderId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  adminUpdateSettings: (payload) =>
    apiRequest("/api/admin/settings", { method: "PUT", body: JSON.stringify(payload) }),
  adminUpdateInquiry: (id, payload) =>
    apiRequest(`/api/admin/inquiries/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
};
