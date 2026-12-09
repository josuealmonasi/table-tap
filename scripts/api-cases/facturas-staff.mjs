import { randomUUID } from "node:crypto";

const API = "/api/facturas/staff";
const PDF = "%PDF-1.7\n%%EOF\n";
const XML = '<?xml version="1.0"?><cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4"></cfdi:Comprobante>';
const BUCKET = "cfdi-files";
const requestId = randomUUID();
const orderId = randomUUID();

async function arrange(f, { status = "new", claim = false, documents = false } = {}) {
  const { admin, restaurant } = f;
  const storage = admin.storage.from(BUCKET);
  const key = kind => `${restaurant.id}/${requestId}/${kind}`;
  const cleanup = async () => {
    const removed = await admin.from("cfdi_requests").delete().eq("restaurant_id", restaurant.id).eq("id", requestId);
    if (removed.error) throw removed.error;
    const orders = await admin.from("orders").delete().eq("restaurant_id", restaurant.id).eq("id", orderId);
    if (orders.error) throw orders.error;
    if (documents) {
      const objects = await storage.remove([key("pdf"), key("xml")]);
      if (objects.error) throw objects.error;
    }
  };
  try {
    const request = await admin.from("cfdi_requests").insert({
      id: requestId, restaurant_id: restaurant.id, source: "manual", status, folio: "API-INVOICE",
      purchase_date: "2026-01-01", amount: 12.34, currency: "MXN",
    });
    if (request.error) throw request.error;
    const order = await admin.from("orders").insert({
      id: orderId, restaurant_id: restaurant.id, items: [], subtotal: 12.34, total: 12.34,
      currency: "MXN", paid: true, status: "completed",
    });
    if (order.error) throw order.error;
    if (claim) {
      const claimed = await admin.from("cfdi_claims").insert({ restaurant_id: restaurant.id, request_id: requestId, order_id: orderId });
      if (claimed.error) throw claimed.error;
    }
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function arrangeForeignRequest(f) {
  const id = randomUUID();
  const { admin } = f;
  const cleanup = async () => {
    const { error } = await admin.from("restaurants").delete().eq("id", id);
    if (error) throw error;
  };
  const tenant = await admin.from("restaurants").insert({ id, name: `Invoice gate ${id}`, plan: "carta", plan_status: "active" });
  if (tenant.error) throw tenant.error;
  try {
    const invoice = await admin.from("cfdi_requests").insert({ id: requestId, restaurant_id: id, source: "assisted" });
    if (invoice.error) throw invoice.error;
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

const write = (f, path, body, contentType = "application/json") => fetch(f.base + API + path, {
  method: "POST",
  headers: { cookie: f.who.owner, "Content-Type": contentType },
  body: contentType === "application/json" ? JSON.stringify(body) : body,
});

export function facturasStaffCases() {
  const uuid = randomUUID();
  const transition = `${API}/transition`;
  const match = `${API}/match`;
  const files = `${API}/files?request=${requestId}&kind=pdf`;
  const exportPath = `${API}/export`;
  const start = { requestId, to: "in_progress" };
  const issue = { requestId, to: "issued", cfdiUuid: uuid };
  const started = f => arrange(f, { status: "in_progress" });
  const statusIs = wanted => async (d, f) => {
    const { data, error } = await f.admin.from("cfdi_requests").select("status")
      .eq("restaurant_id", f.restaurant.id).eq("id", requestId).single();
    return !error && d.ok === true && data.status === wanted || `request did not become ${wanted}`;
  };

  return [
    { name: "Invoice: manager starts a request", as: "manager", method: "POST", path: transition,
      arrange, body: start, expect: [200], check: statusIs("in_progress") },
    { name: "Invoice: kitchen cannot start a request", as: "kitchen", method: "POST", path: transition,
      arrange, body: start, expect: [403] },
    { name: "Invoice: owner cannot start another tenant’s request", as: "owner", method: "POST", path: transition,
      arrange: arrangeForeignRequest, body: start, expect: [404] },
    { name: "Invoice: owner matches an order", as: "owner", method: "POST", path: match,
      arrange, body: { requestId, orderIds: [orderId] }, expect: [200],
      check: async (d, f) => {
        const { data, error } = await f.admin.from("cfdi_claims").select("order_id")
          .eq("restaurant_id", f.restaurant.id).eq("request_id", requestId).single();
        return !error && d.ok === true && data.order_id === orderId || "order was not claimed";
      } },
    { name: "Invoice: cannot issue without files", as: "owner", method: "POST", path: transition,
      arrange: started, body: issue, expect: [409], expectError: /PDF.*XML/ },
    { name: "Invoice: owner rejects and releases the claim", as: "owner", method: "POST", path: transition,
      arrange: f => arrange(f, { claim: true }), body: { requestId, to: "rejected", reason: "Wrong receipt" },
      expect: [200], check: async (d, f) => {
        const { count, error } = await f.admin.from("cfdi_claims").select("order_id", { count: "exact", head: true })
          .eq("restaurant_id", f.restaurant.id).eq("request_id", requestId);
        return !error && count === 0 && await statusIs("rejected")(d, f) === true || "request was not rejected or still has a claim";
      } },
    { name: "Invoice: owner uploads both files and issues", as: "owner", method: "POST", path: files,
      arrange: f => arrange(f, { status: "in_progress", claim: true, documents: true }),
      rawBody: true, headers: { "Content-Type": "application/octet-stream" }, body: PDF, expect: [200],
      check: async (d, f) => {
        const xml = await write(f, `/files?request=${requestId}&kind=xml`, XML, "application/octet-stream");
        const issued = await write(f, "/transition", issue);
        const { data, error } = await f.admin.from("cfdi_files").select("kind, object_key, sha256")
          .eq("restaurant_id", f.restaurant.id).eq("request_id", requestId);
        return d.ok === true && xml.ok && issued.ok && !error && data.length === 2
          && data.every(row => row.object_key === `${f.restaurant.id}/${requestId}/${row.kind}` && row.sha256.length === 64)
          && await statusIs("issued")(await issued.json(), f) === true || "files were not recorded or issue failed";
      } },
    { name: "Invoice: manager downloads the month CSV", as: "manager", method: "GET", path: exportPath,
      arrange, expect: [200],
      check: (_d, _f, { response, text }) => response.headers.get("content-type")?.startsWith("text/csv")
        && response.headers.get("cache-control") === "private, no-store" && text.includes(`"${requestId}"`)
        || "CSV response did not contain the tenant request" },
  ];
}
