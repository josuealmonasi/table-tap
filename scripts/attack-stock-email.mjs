import { randomBytes, randomUUID } from "node:crypto";

const PATH = "/api/stock-email";

export async function attackStockEmail({ admin, base, who, home, neighbour, ok, bad }) {
  const mark = randomUUID();
  const email = `stock-${mark}@example.test`;
  const id = randomUUID();
  const otherId = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const otherToken = randomBytes(32).toString("base64url");
  const recipients = () => admin.from("stock_email_recipients");
  const staff = () => admin.from("staff");
  const settings = () => admin.from("restaurants").select("stock_email").eq("id", home.id).single();

  async function request(method, body, cookie, path = PATH) {
    return (await fetch(base + path, {
      method, headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body),
    })).status;
  }

  async function recipientStatus(restaurantId, recipientId) {
    const { data, error } = await recipients().select("status").eq("restaurant_id", restaurantId).eq("id", recipientId).maybeSingle();
    if (error) throw error;
    return data?.status;
  }

  const { data: original, error: originalError } = await settings();
  if (originalError) { bad(`inventory email settings: ${originalError.message}`); return; }
  let kitchenId;
  try {
    const { error } = await recipients().insert([
      { id, restaurant_id: home.id, email, stop_token: token, status: "confirmed", added_by: mark },
      { id: otherId, restaurant_id: neighbour.id, email, stop_token: otherToken, status: "confirmed", added_by: mark },
    ]);
    if (error) throw error;

    const removed = await request("DELETE", { id: otherId, restaurantId: neighbour.id }, who.manager);
    if (removed === 404 && await recipientStatus(neighbour.id, otherId) === "confirmed") ok("a manager cannot remove another restaurant's recipient");
    else bad(`foreign recipient removal answered ${removed} or changed the foreign row`);

    const roles = [["kitchen", who.kitchen], ["waiter", who.waiter], ["support", who.kitchen]];
    for (const [role, cookie] of roles) {
      if (role === "support") {
        const { data, error: roleError } = await staff().update({ role: "support" }).eq("restaurant_id", home.id)
          .eq("email", "demo-kitchen@tabletap.shop").eq("role", "kitchen").select("id").single();
        if (roleError) throw roleError;
        kitchenId = data.id;
      }
      const denied = await Promise.all([
        request("GET", undefined, cookie), request("PATCH", { enabled: false, hour: 1 }, cookie),
        request("POST", { email }, cookie), request("DELETE", { id }, cookie),
      ]);
      const { data: after, error: afterError } = await settings();
      if (afterError) throw afterError;
      if (denied.every(status => status === 403) && JSON.stringify(after.stock_email) === JSON.stringify(original.stock_email) &&
          await recipientStatus(home.id, id) === "confirmed") ok(`${role} cannot read or change inventory email settings and recipients`);
      else bad(`${role} reached inventory email settings or recipients (${denied.join("/")})`);
    }

    // The public stop token can only stop its own recipient. The caller's
    // session and any restaurant or recipient supplied in JSON cannot retarget it.
    const stopped = await request("POST", { token: otherToken, restaurantId: home.id, id }, who.manager, `${PATH}/stop`);
    if (stopped === 200 && await recipientStatus(home.id, id) === "confirmed" && await recipientStatus(neighbour.id, otherId) === "stopped") {
      ok("a foreign stop token affects only its own recipient, regardless of the signed-in tenant");
    } else bad(`foreign stop token answered ${stopped} or touched the wrong recipient`);

    const oneClick = await fetch(`${base}${PATH}/stop?t=${token}`, {
      method: "POST", body: new URLSearchParams({ "List-Unsubscribe": "One-Click" }),
    });
    if (oneClick.status === 200 && await recipientStatus(home.id, id) === "stopped") ok("one-click unsubscribe stops only its recipient");
    else bad(`one-click unsubscribe answered ${oneClick.status} or left the recipient active`);
  } catch (error) {
    bad(`inventory email access: ${error.message}`);
  } finally {
    const cleanup = [
      recipients().delete().eq("restaurant_id", home.id).eq("id", id),
      recipients().delete().eq("restaurant_id", neighbour.id).eq("id", otherId),
    ];
    if (kitchenId) cleanup.push(staff().update({ role: "kitchen" }).eq("restaurant_id", home.id).eq("id", kitchenId));
    const { data: after, error } = await settings();
    if (error) bad(`inventory email cleanup could not read settings: ${error.message}`);
    else if (JSON.stringify(after.stock_email) !== JSON.stringify(original.stock_email)) {
      cleanup.push(admin.from("restaurants").update(original).eq("id", home.id));
    }
    for (const result of await Promise.all(cleanup)) {
      if (result.error) bad(`inventory email cleanup: ${result.error.message}`);
    }
  }
}
