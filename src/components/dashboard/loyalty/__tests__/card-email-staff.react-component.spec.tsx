// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import { standing } from "@/lib/loyalty/standing";
import { NextRequest } from "next/server";
import StampOutcome from "../StampOutcome.react-component";
import CardLookupResult from "../CardLookupResult.react-component";
import AttachCard from "../AttachCard.react-component";
const f = vi.hoisted(() => ({ scan: null as null | ((raw: string) => string) }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor("es"), key, vars) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => async () => true }));
vi.mock("@/components/dashboard/QrScanner.react-component", () => ({ default: ({ onRead }: { onRead: typeof f.scan }) => { f.scan = onRead; return <span data-scanner />; } }));
vi.mock("@/lib/api-guard", () => ({ actingCardKeeper: async () => ({ restaurantId: "restaurant" }) }));
vi.mock("@/lib/loyalty/server", () => ({
  CARD_COLUMNS: "id, goal",
  programOf: async () => null,
  cardState: async () => ({ progress: 7, ladder: [{ visits: 5, reward: "Coffee" }], done: [] }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: () => {
    const q = {
      select: () => q, eq: () => q, order: () => q, limit: async () => ({ data: [] }),
      maybeSingle: async () => ({ data: { id: "card", goal: 5, round_no: 1, created_at: "2026-11-11" } }),
      single: async () => ({ data: { timezone: "UTC" } }),
    };
    return q;
  },
}) }));
let root: Root, host: HTMLDivElement;
const code = "K7QM3XW9K7P2";
const progress = standing(1, [{ visits: 8, reward: "Coffee" }]);
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/loyalty/card-email") return Response.json({ email: "j***@hotmail.com" });
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.verify) return Response.json({ matches: body.code === code }, { status: body.code === code ? 200 : 404 });
    return Response.json({ enabled: true, card: { suffix: "K7P2", progress: 1, goal: 8 } });
  }));
  host = document.createElement("div"); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
async function render(children: React.ReactNode) {
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>));
}
it.each(["stamp", "lookup", "attach"])("%s exposes the shared masked email editor", async screen => {
  await render(screen === "stamp" ? <StampOutcome outcome={{ code, standing: progress, round: 1, kind: "stamp", stamped: true }} busy={false} error={null} onRedeem={vi.fn()} onAnother={vi.fn()} />
    : screen === "lookup" ? <CardLookupResult code={code} card={{ suffix: "K7P2", standing: progress, allowedAdjustments: [-1, 1, 2, 3], round: 1, since: "2026-11-11", visits: [], redeemed: [] }} active onChanged={vi.fn()} onDeleted={vi.fn()} />
      : <AttachCard active target={{ preview: true }} selection={{ code, suffix: "K7P2", progress: 1, goal: 8 }} />);
  expect(host.textContent).toContain("j***@hotmail.com"); expect(host.textContent).toContain("Agregar/cambiar correo");
  expect(fetch).toHaveBeenCalledWith("/api/loyalty/card-email", expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "read", code }),
  }));
});
it("a manager can delete a looked-up card while its program is paused", async () => {
  const onDeleted = vi.fn();
  await render(<CardLookupResult code={code} card={{ suffix: "K7P2", standing: progress, allowedAdjustments: [-1, 1, 2, 3], round: 1, since: "2026-11-11", visits: [], redeemed: [] }}
    active={false} onChanged={vi.fn()} onDeleted={onDeleted} />);
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Borrar tarjeta")!.click());
  expect(fetch).toHaveBeenCalledWith("/api/loyalty/lookup", expect.objectContaining({
    method: "DELETE", body: JSON.stringify({ code }),
  }));
  expect(onDeleted).toHaveBeenCalledWith(code);
});
it("only offers deltas that put banked stamps within the goal", async () => {
  const { POST } = await import("@/app/api/loyalty/lookup/route");
  const response = await POST(new NextRequest("https://test/api/loyalty/lookup", { method: "POST", body: JSON.stringify({ code }) }));
  const card = await response.json();
  await render(<CardLookupResult code={code} card={card} active support onChanged={vi.fn()} onDeleted={vi.fn()} />);
  expect(card.standing.visits).toBe(5);
  expect(card.suffix).toBe("CARD");
  expect(JSON.stringify(card)).not.toContain(code);
  expect(host.textContent).not.toContain("K7QM-3XW9-K7P2");
  const steps = host.querySelectorAll<HTMLButtonElement>("[data-stamp-adjust] [role=group] button:not(:disabled)");
  expect([...steps].map(b => b.textContent)).toEqual(["−3", "−2"]);
});
it("an existing bill can scan its card to edit without receiving its bearer code from the bill", async () => {
  await render(<AttachCard active target={{ tableId: "table" }} />);
  expect(host.textContent).toContain("Escanea la tarjeta para consultar su correo");
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Agregar/cambiar correo")!.click());
  await act(async () => { f.scan!("https://tabletap.test/rewards?c=K7QM3XW9K7P2"); });
  expect(host.textContent).toContain("j***@hotmail.com");
});
it("refuses a different card while checking an attached card's email", async () => {
  await render(<AttachCard active target={{ tableId: "table" }} />);
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Agregar/cambiar correo")!.click());
  await act(async () => { f.scan!("K7QM3XW9ABCD"); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("K7P2");
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === "/api/loyalty/card-email")).toBe(false);
});
