import * as React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import { pendingHarness } from "./pending-ui-harness";

const state = vi.hoisted(() => ({ ui: null as unknown as ReturnType<typeof pendingHarness>, fetch: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useEffect: vi.fn(),
  useState: (v: unknown) => state.ui.useState(v), useRef: (v: unknown) => state.ui.useRef(v),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (k: string) => translate(messagesFor("en"), k) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? children : null }));
import CashMovementDialog from "@/components/dashboard/cash/CashMovementDialog.react-component";

beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("fetch", state.fetch);
  state.ui = pendingHarness(); state.fetch.mockReset().mockResolvedValue(Response.json({ id: "saved" }));
});
const body = (at = 0) => JSON.parse(state.fetch.mock.calls[at][1].body);
const dialog = (kind: "withdrawal" | "opening" | null) =>
  <CashMovementDialog kind={kind} currency="MXN" shiftId="shift" onClose={vi.fn()} onSaved={vi.fn()} />;

it.each(["other", "tips"])("submits the selected withdrawal purpose %s", async purpose => {
  state.ui.render(() => dialog("withdrawal"));
  expect(state.ui.all("select")[0].props.value).toBe("other");
  expect(state.ui.text()).toContain("Other withdrawal");
  expect(state.ui.text()).toContain("Tips paid out");
  state.ui.change(state.ui.all("input")[0], "25");
  if (purpose === "tips") state.ui.change(state.ui.all("select")[0], "tips");
  await state.ui.submit();
  expect(state.fetch.mock.calls[0][0]).toBe("/api/cash-drawer");
  expect(body()).toMatchObject({ kind: "withdrawal", amount: "25", purpose, shiftId: "shift" });
  expect(body().ref).toBeTypeOf("string");
});
it("keeps a lost reply's purpose frozen when reopened and retries the exact body", async () => {
  let kind: "withdrawal" | null = "withdrawal";
  state.fetch.mockRejectedValueOnce(new Error("lost reply"));
  state.ui.render(() => dialog(kind));
  state.ui.change(state.ui.all("input")[0], "25");
  state.ui.change(state.ui.all("select")[0], "tips");
  await state.ui.submit();
  kind = null; state.ui.render(); kind = "withdrawal"; state.ui.render();
  expect(state.ui.all("select")[0].props.value).toBe("tips");
  expect(state.ui.all("select")[0].disabled).toBe(true);
  state.ui.change(state.ui.all("select")[0], "other");
  await state.ui.submit();
  expect(body(1)).toEqual(body());
  kind = null; state.ui.render(); kind = "withdrawal"; state.ui.render();
  expect(state.ui.all("select")[0].props.value).toBe("other");
});
it("opens fresh with other after an unsent tips withdrawal is dismissed", () => {
  let kind: "withdrawal" | null = "withdrawal";
  state.ui.render(() => dialog(kind)); state.ui.change(state.ui.all("select")[0], "tips");
  kind = null; state.ui.render(); kind = "withdrawal"; state.ui.render();
  expect(state.ui.all("select")[0].props.value).toBe("other");
});
it("keeps drawer opening separate from withdrawal purposes", async () => {
  state.ui.render(() => dialog("opening"));
  expect(state.ui.all("select")).toHaveLength(0);
  state.ui.change(state.ui.all("input")[0], "100"); await state.ui.submit();
  expect(state.fetch.mock.calls[0][0]).toBe("/api/cash-shift");
  expect(body()).toEqual({ action: "open", amount: "100", currency: expect.any(String), ref: expect.stringMatching(/^[0-9a-f-]{36}$/) });
});
it("reviewbills 4: an opening counted in pesos is never sent as dollars after the menu switches", async () => {
  let currency = "MXN";
  state.ui.render(() => <CashMovementDialog kind="opening" currency={currency} shiftId="shift" onClose={vi.fn()} onSaved={vi.fn()} />);
  state.ui.change(state.ui.all("input")[0], "500");
  currency = "USD"; state.ui.render();
  expect(state.ui.text()).toContain("MXN");
  await state.ui.submit();
  expect(state.fetch).not.toHaveBeenCalled();
  expect(state.ui.all("input")[0].props.value).toBe("");
  expect(state.ui.text()).toContain("USD");
  state.ui.change(state.ui.all("input")[0], "25"); await state.ui.submit();
  expect(body()).toMatchObject({ action: "open", amount: "25", currency: "USD" });
});
it("reopens in the server-confirmed currency while the page is stale", async () => {
  let kind: "opening" | null = "opening";
  state.fetch.mockResolvedValueOnce(Response.json({ error: "changed", currency: "USD" }, { status: 409 }));
  state.ui.render(() => dialog(kind));
  state.ui.change(state.ui.all("input")[0], "500"); await state.ui.submit();
  kind = null; state.ui.render();
  kind = "opening"; state.ui.render();
  expect(state.ui.text()).toContain("USD");
  state.ui.change(state.ui.all("input")[0], "25"); await state.ui.submit();
  expect(body(1)).toMatchObject({ amount: "25", currency: "USD" });
});

it("requires a new count after the page catches up and the currency changes again", async () => {
  let currency = "MXN";
  state.fetch.mockResolvedValueOnce(Response.json({ error: "changed", currency: "USD" }, { status: 409 }));
  state.ui.render(() => <CashMovementDialog kind="opening" currency={currency} shiftId="shift" onClose={vi.fn()} onSaved={vi.fn()} />);
  state.ui.change(state.ui.all("input")[0], "500"); await state.ui.submit();
  currency = "USD"; state.ui.render();
  state.ui.change(state.ui.all("input")[0], "25");
  currency = "MXN"; state.ui.render();
  await state.ui.submit();
  expect(state.fetch).toHaveBeenCalledTimes(1);
  expect(state.ui.all("input")[0].props.value).toBe("");
  expect(state.ui.text()).toContain("MXN");
  state.ui.change(state.ui.all("input")[0], "100"); await state.ui.submit();
  expect(body(1)).toMatchObject({ amount: "100", currency: "MXN" });
});
it("reviewbills2: a lost opening reopens with its own count and currency, and resends exactly them", async () => {
  let kind: "opening" | null = "opening"; let currency = "MXN";
  state.fetch.mockRejectedValueOnce(new Error("lost reply"));
  state.ui.render(() => <CashMovementDialog kind={kind} currency={currency} shiftId="shift" onClose={vi.fn()} onSaved={vi.fn()} />);
  state.ui.change(state.ui.all("input")[0], "500"); await state.ui.submit();
  kind = null; state.ui.render(); currency = "USD"; kind = "opening"; state.ui.render();
  expect(state.ui.all("input")[0].props.value).toBe("500");
  expect(state.ui.all("input")[0].disabled).toBe(true);
  expect(state.ui.text()).toContain("MXN");
  await state.ui.submit();
  expect(body(1)).toEqual(body(0));
  expect(body(1)).toMatchObject({ amount: "500", currency: "MXN" });
});
it("reviewbills2: the server's currency holds until the page's refresh agrees", async () => {
  state.fetch.mockResolvedValueOnce(Response.json({ error: "changed", currency: "USD" }, { status: 409 }));
  state.ui.render(() => dialog("opening"));
  state.ui.change(state.ui.all("input")[0], "500"); await state.ui.submit();
  expect(state.ui.text()).toContain("USD");
  state.ui.change(state.ui.all("input")[0], "25"); await state.ui.submit();
  expect(body(1)).toMatchObject({ amount: "25", currency: "USD" });
});
