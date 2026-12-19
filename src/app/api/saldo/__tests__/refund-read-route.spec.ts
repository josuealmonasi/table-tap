import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ manager: vi.fn(), limited: vi.fn(), digest: vi.fn(), queries: [] as Array<{table:string;filters:Array<[string,...unknown[]]>}> }));
vi.mock("@/lib/api-guard", () => ({ actingManagerWithRestaurant: m.manager }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: m.limited }));
vi.mock("@/lib/loyalty/credential", () => ({ codeDigest: m.digest }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from(table: string) { const query = { table, filters: [] as Array<[string,...unknown[]]>, rows: [] as unknown[],
    select() { return this; }, eq(key: string, ...args: unknown[]) { this.filters.push([key,...args]); return this; },
    in(key: string, ...args: unknown[]) { this.filters.push([key,...args]); return this; }, or(...args: unknown[]) { this.filters.push(["or",...args]); return this; },
    order() { return this; }, limit() { return this; }, maybeSingle() { m.queries.push({table:this.table,filters:this.filters}); return Promise.resolve({data:this.rows[0]??null,error:null}); },
    then(resolve: (value: unknown) => unknown) { m.queries.push({table:this.table,filters:this.filters}); return Promise.resolve({data:this.rows,error:null}).then(resolve); },
  }; const data: Record<string,unknown[]> = {
    saldo_refunds: [], saldo_refund_obligations: [], saldo_refund_attempts: [], saldo_fundings: [{id:"funding",entry_id:"load-entry",account_id:"account",rail:"cash",amount_cents:10000,credited_at:"2026-01-01"}],
    loyalty_cards: [{id:"card"}], saldo_accounts: [{id:"account",status:"frozen"}],
    saldo_entries: [{id:"load-entry",amount_cents:10000,created_at:"2026-01-01"}],
    saldo_lots: [{id:"lot",entry_id:"load-entry",amount_cents:10000}],
    saldo_lot_draws: [{lot_id:"lot",amount_cents:2000}], saldo_lot_returns: [{lot_id:"lot",amount_cents:500}],
  }; query.rows = data[table] ?? []; return query; },
  rpc: async () => ({data:{available_cents:8500},error:null}),
}) }));
vi.mock("@/lib/api-error", async () => { const {NextResponse}=await import("next/server"); return {apiError:async (_key:string,status:number)=>NextResponse.json({error:_key},{status})}; });
import { POST } from "../refund/read/route";

const req = (body: unknown) => new NextRequest("https://local/api/saldo/refund/read",{method:"POST",body:JSON.stringify(body)});
beforeEach(()=>{vi.clearAllMocks();m.queries.length=0;m.manager.mockResolvedValue({actor:{restaurantId:"restaurant-a",role:"manager"},userId:"manager-a"});m.limited.mockResolvedValue(false);m.digest.mockReturnValue("digest");});

it("digests the body card, scopes every query, returns balance and the SQL left-to-refund expression",async()=>{
  const response=await POST(req({code:"0123-4567-89AB"})); const data=await response.json();
  expect(response.headers.get("cache-control")).toBe("private, no-store"); expect(data.account.status).toBe("frozen");
  expect(data.account.topups[0]).toMatchObject({fundingId:"funding",leftCents:8500});
  expect(m.digest).toHaveBeenCalledWith("0123456789AB");
  expect(m.queries.every(query=>query.filters.some(([key,value])=>key==="restaurant_id"&&value==="restaurant-a"))).toBe(true);
  expect(JSON.stringify(m.queries)).not.toContain("0123456789AB");
});

it("keeps the restaurant's outstanding debt readable without a live card",async()=>{
  m.manager.mockResolvedValue({actor:{restaurantId:"restaurant-a",role:"owner"},userId:"owner-a"});
  const response=await POST(req({})); expect(response.status).toBe(200); expect((await response.json()).account).toBeUndefined();
  expect(m.queries.some(query=>query.table==="saldo_refund_obligations")).toBe(true);
});

it("refuses staff and checks the limiter before reading a code",async()=>{
  m.manager.mockResolvedValue(null); expect((await POST(req({code:"000000000000"}))).status).toBe(403);
  m.manager.mockResolvedValue({actor:{restaurantId:"restaurant-a"},userId:"manager-a"});m.limited.mockResolvedValue(true);
  expect((await POST(req({code:"000000000000"}))).status).toBe(429); expect(m.digest).not.toHaveBeenCalled();
});
