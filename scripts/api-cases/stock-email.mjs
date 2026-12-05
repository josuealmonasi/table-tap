import { createHash, randomBytes, randomUUID } from "node:crypto";

const PATH = "/api/stock-email";
const NOT_FOUND = /no encontrado|not found/i;
const OWNER = "demo@tabletap.shop";
const MANAGER = "demo-manager@tabletap.shop";

async function recipient(f, id, token, status = "confirmed") {
  const { error } = await f.admin.from("stock_email_recipients").insert({
    id, restaurant_id: f.restaurant.id, email: `${id}@example.test`, status,
    stop_token: status === "confirmed" ? token : randomBytes(32).toString("base64url"),
    confirm_token_hash: status === "pending" ? createHash("sha256").update(token).digest("hex") : null,
    added_by: "api-stock-email",
  });
  if (error) throw error;
  return () => remove(f, "id", id);
}

async function remove(f, column, value) {
  const { error } = await f.admin.from("stock_email_recipients").delete().eq("restaurant_id", f.restaurant.id).eq(column, value);
  if (error) throw error;
}

async function readRecipient(f, column, value) {
  const { data, error } = await f.admin.from("stock_email_recipients").select("id, status, confirm_token_hash, member_user_id")
    .eq("restaurant_id", f.restaurant.id).eq(column, value).maybeSingle();
  if (error) throw error;
  return data;
}

async function restaurantState(f, fixture = {}) {
  const { data, error } = await f.admin.from("restaurants").select("stock_email, plan_status").eq("id", f.restaurant.id).single();
  if (error) throw error;
  if (Object.keys(fixture).length) {
    const { error: setError } = await f.admin.from("restaurants").update(fixture).eq("id", f.restaurant.id);
    if (setError) throw setError;
  }
  return async () => {
    const { error: restoreError } = await f.admin.from("restaurants").update(data).eq("id", f.restaurant.id);
    if (restoreError) throw restoreError;
  };
}

export function stockEmailCases() {
  const confirmId = randomUUID();
  const confirmToken = randomBytes(32).toString("base64url");
  const stopId = randomUUID();
  const stopToken = randomBytes(32).toString("base64url");
  const deleteId = randomUUID();
  const request = { enabled: false, hour: 8, days: [1, 3], scope: "all" };

  return [
    { name: "GET /api/stock-email (manager)", as: "manager", method: "GET", path: PATH, expect: [200],
      check: data => (typeof data.settings?.enabled === "boolean" && typeof data.locked === "boolean" && data.max === 10 &&
        Array.isArray(data.recipients) && data.recipients.every(row => typeof row.confirm_sent_at === "string" &&
          !("stop_token" in row) && !("confirm_token_hash" in row) && !("member_user_id" in row))) || "invalid settings or private fields in the response" },
    { name: "GET /api/stock-email (plan without inventory)", as: "owner", method: "GET", path: PATH, expect: [409],
      arrange: f => f.onCarta(), expectError: /no incluye el manejo de inventario|does not include inventory tracking/i },
    { name: "PATCH /api/stock-email", as: "owner", method: "PATCH", path: PATH, body: request, expect: [200],
      arrange: f => restaurantState(f),
      check: async (data, f) => {
        const { data: row, error } = await f.admin.from("restaurants").select("stock_email").eq("id", f.restaurant.id).single();
        if (error) throw error;
        return (data.settings?.hour === 8 && row.stock_email.hour === 8 && row.stock_email.scope === "all" &&
          row.stock_email.days.join() === "1,3") || "settings did not persist";
      } },
    { name: "PATCH /api/stock-email (invalid hour)", as: "owner", method: "PATCH", path: PATH,
      body: { enabled: true, hour: 24 }, expect: [400], expectError: /configuración del correo de inventario|inventory email settings/i },
    { name: "PATCH /api/stock-email (no inventory sections selected)", as: "owner", method: "PATCH", path: PATH,
      body: { enabled: true, products: false, ingredients: false }, expect: [400],
      expectError: /selecciona al menos una sección de inventario|select at least one inventory section/i },
    { name: "PATCH /api/stock-email (owner disables on a locked plan)", as: "owner", method: "PATCH", path: PATH,
      body: { enabled: false, hour: 22 }, expect: [200],
      arrange: f => restaurantState(f, { plan_status: "locked", stock_email: { enabled: true, hour: 8 } }),
      check: data => (data.settings?.enabled === false && data.settings?.hour === 8) || "locked settings changed beyond disabling" },
    // A staff login confirms from its inbox like anyone else: a platform admin
    // can create one already marked verified (sweep-stock 1). With mail
    // configured the invitation goes out (200, pending); without it, as in CI,
    // the route answers 503 and expires the invitation. Never confirmed.
    { name: "POST /api/stock-email (team login waits for its inbox)", as: "owner", method: "POST", path: PATH,
      body: { email: MANAGER }, expect: [200, 503],
      arrange: async f => () => remove(f, "email", MANAGER),
      check: async (data, f) => {
        const row = await readRecipient(f, "email", MANAGER);
        if (row?.status === "confirmed" || row?.member_user_id) return "a team login was confirmed without its inbox";
        if (data?.error && !/correo de confirmación|confirmation email/i.test(data.error)) return `unexpected refusal: ${data.error}`;
        return row ? true : "no invitation row was recorded";
      } },
    { name: "POST /api/stock-email (invalid address)", as: "owner", method: "POST", path: PATH,
      body: { email: "invalid" }, expect: [400], expectError: /correo válido|valid email address/i },
    { name: "POST /api/stock-email (duplicate address)", as: "manager", method: "POST", path: PATH,
      body: { email: OWNER }, expect: [409], expectError: /ya está en la lista|already on the list/i,
      arrange: async f => {
        const id = randomUUID();
        const { error } = await f.admin.from("stock_email_recipients").insert({
          id, restaurant_id: f.restaurant.id, email: OWNER, status: "confirmed",
          stop_token: randomBytes(32).toString("base64url"), added_by: "api-stock-email",
        });
        if (error) throw error;
        return () => remove(f, "id", id);
      } },
    { name: "DELETE /api/stock-email", as: "manager", method: "DELETE", path: PATH, body: { id: deleteId }, expect: [200],
      arrange: f => recipient(f, deleteId, randomBytes(32).toString("base64url")),
      check: async (_data, f) => (await readRecipient(f, "id", deleteId))?.status === "stopped" || "recipient was not stopped" },
    { name: "DELETE /api/stock-email (missing address)", as: "manager", method: "DELETE", path: PATH,
      body: { id: randomUUID() }, expect: [404], expectError: NOT_FOUND },
    { name: "POST /api/stock-email/confirm", as: "diner", method: "POST", path: "/api/stock-email/confirm", body: { token: confirmToken },
      expect: [200], arrange: f => recipient(f, confirmId, confirmToken, "pending"),
      check: async (data, f) => {
        const row = await readRecipient(f, "id", confirmId);
        return (data.restaurant === f.restaurant.name && row?.status === "confirmed" && row.confirm_token_hash === null) ||
          "pending address was not confirmed with a single-use link";
      } },
    { name: "POST /api/stock-email/confirm (unknown link)", as: "diner", method: "POST", path: "/api/stock-email/confirm",
      body: { token: randomBytes(32).toString("base64url") }, expect: [404], expectError: NOT_FOUND },
    { name: "POST /api/stock-email/stop", as: "diner", method: "POST", path: "/api/stock-email/stop", body: { token: stopToken },
      expect: [200], arrange: f => recipient(f, stopId, stopToken),
      check: async (_data, f) => {
        const row = await readRecipient(f, "id", stopId);
        return (row?.status === "stopped" && row.confirm_token_hash === null) || "address did not retain its unsubscribe";
      } },
    { name: "POST /api/stock-email/stop (missing one-click form)", as: "diner", method: "POST",
      path: `/api/stock-email/stop?t=${stopToken}`, body: { token: stopToken }, expect: [400], expectError: /solicitud inválida|invalid request/i },
    { name: "POST /api/stock-email/stop (unknown link)", as: "diner", method: "POST", path: "/api/stock-email/stop",
      body: { token: randomBytes(32).toString("base64url") }, expect: [404], expectError: NOT_FOUND },
  ];
}
