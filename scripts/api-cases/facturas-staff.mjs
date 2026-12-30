import { createHmac, randomUUID } from "node:crypto";

const API = "/api/facturas/staff";
const BUCKET = "cfdi-files";
const requestId = randomUUID();
const orderId = randomUUID();

function invoicePdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  return pdf + `xref\n0 4\n0000000000 65535 f \n${offsets.join("")}`
    + `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

// The page offers an order by an opaque reference; built here as src/lib/facturas/match.ts builds it.
const matchRef = () => createHmac("sha256", process.env.SUPABASE_SECRET_KEY)
  .update(`cfdi-match-v1|${requestId}|${orderId}`).digest("base64url");

const stampedXml = uuid => `<?xml version="1.0"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4">
  <cfdi:Complemento><tfd:TimbreFiscalDigital xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" UUID="${uuid}" /></cfdi:Complemento>
</cfdi:Comprobante>`;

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
      for (const kind of ["pdf", "xml"]) {
        const folder = key(kind);
        const { data, error } = await storage.list(folder);
        if (error) throw error;
        if (data.length) {
          const objects = await storage.remove(data.map(object => `${folder}/${object.name}`));
          if (objects.error) throw objects.error;
        }
      }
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
      arrange, body: () => ({ requestId, codes: `ORD-${orderId.slice(0, 6)}`, refs: [matchRef()] }), expect: [200],
      check: async (d, f) => {
        const { data, error } = await f.admin.from("cfdi_claims").select("order_id")
          .eq("restaurant_id", f.restaurant.id).eq("request_id", requestId).single();
        return !error && d.ok === true && data.order_id === orderId || "order was not claimed";
      } },
    { name: "Invoice: an order id is not a choice the page offered", as: "owner", method: "POST", path: match,
      arrange, body: { requestId, codes: `ORD-${orderId.slice(0, 6)}`, refs: [orderId] }, expect: [404] },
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
      rawBody: true, headers: { "Content-Type": "application/octet-stream" }, body: invoicePdf, expect: [200],
      check: async (d, f) => {
        const xml = await write(f, `/files?request=${requestId}&kind=xml`, stampedXml(uuid), "application/octet-stream");
        const mismatch = await write(f, "/transition", { ...issue, cfdiUuid: randomUUID() });
        if (mismatch.status !== 409) return "issuance did not refuse the mismatched UUID";
        const issued = await write(f, "/transition", issue);
        const { data, error } = await f.admin.from("cfdi_files").select("kind, object_key, sha256")
          .eq("restaurant_id", f.restaurant.id).eq("request_id", requestId);
        return d.ok === true && xml.ok && issued.ok && !error && data.length === 2
          && data.every(row => row.object_key.startsWith(`${f.restaurant.id}/${requestId}/${row.kind}/`)
            && /^[a-f0-9-]{36}$/.test(row.object_key.split("/").at(-1)) && row.sha256.length === 64)
          && await statusIs("issued")(await issued.json(), f) === true || "files were not recorded or issue failed";
      } },
    { name: "Invoice: manager downloads the month CSV", as: "manager", method: "GET", path: exportPath,
      arrange, expect: [200],
      check: (_d, _f, { response, text }) => response.headers.get("content-type")?.startsWith("text/csv")
        && response.headers.get("cache-control") === "private, no-store" && text.includes(`"${requestId}"`)
        || "CSV response did not contain the tenant request" },
  ];
}
