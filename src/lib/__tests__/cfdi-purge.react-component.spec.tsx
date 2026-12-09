import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/cfdi-purge/route";

const { admin } = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: admin }));

function setup() {
  const rpc = vi.fn().mockResolvedValue({ data: 2, error: null });
  const keys = [{ object_key: "tenant/request/pdf" }, { object_key: "tenant/request/xml" }];
  const pending = {
    select: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValueOnce({ data: keys, error: null }).mockResolvedValue({ data: [], error: null }),
  };
  const ack = {
    in: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), select: vi.fn().mockResolvedValue({ data: keys, error: null }),
  };
  const remove = vi.fn().mockResolvedValue({ data: [], error: null });
  const update = vi.fn().mockReturnValue(ack);
  const from = vi.fn().mockReturnValue({ ...pending, update });
  admin.mockReturnValue({ rpc, from, storage: { from: () => ({ remove }) } });
  return { rpc, pending, remove, update, ack, keys: keys.map(row => row.object_key) };
}

const request = (authorization: string) =>
  new Request("https://test/api/cron/cfdi-purge", { headers: { authorization } });

afterEach(() => {
  admin.mockReset();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("scheduled CFDI purge", () => {
  it("refuses the wrong secret before opening a client", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect(admin).not.toHaveBeenCalled();
  });

  it("drains old and newly queued keys, including objects already gone", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    const { rpc, pending, remove, update, ack, keys } = setup();
    const response = await GET(request("Bearer test-secret"));
    expect(await response.json()).toEqual({ ok: true, purged: 2, deleted: 2 });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(rpc).toHaveBeenCalledWith("cfdi_purge_v1");
    expect(pending.limit).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith(keys);
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0]);
    expect(ack.in).toHaveBeenCalledWith("object_key", keys);
  });

  it("leaves failed storage deletes pending", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("CRON_SECRET", "test-secret");
    const { remove, update } = setup();
    remove.mockResolvedValue({ error: {} });
    expect((await GET(request("Bearer test-secret"))).status).toBe(503);
    expect(update).not.toHaveBeenCalled();
  });
});
