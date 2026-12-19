// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import RewardsLookup from "../RewardsLookup.react-component";
const t = (key: string, vars?: Record<string, string | number>) => translate(messagesFor("es"), key, vars);
vi.mock("@/lib/i18n/context", () => ({ useT: () => t, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => async () => true }));
vi.mock("../RewardsCard.react-component", () => ({ default: () => <div>Card</div> }));
vi.mock("@/components/loyalty/CardDownload.react-component", () => ({ default: () => null }));
const code = "K7QM3XW9K7P2";
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  window.history.replaceState(null, "", `/rewards?back=%2Fr%2Fmenu#c=${code}`);
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ email: "diner@example.com", face: { printedCode: "K7QM-3XW9-K7P2" }, restaurant: { id: "r" }, qr: [] })));
  host = document.createElement("div"); root = createRoot(host);
});
it("clears the credential from browser history before looking it up", async () => {
  vi.mocked(fetch).mockImplementationOnce(async () => {
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe("?back=%2Fr%2Fmenu");
    return Response.json({ face: { printedCode: code }, restaurant: { id: "r" } });
  });
  await act(async () => root.render(<React.StrictMode><RewardsLookup /></React.StrictMode>));
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/rewards", expect.objectContaining({
    method: "POST", body: JSON.stringify({ code }),
  }));
  expect(host.textContent).toContain("Card");
});
it("directs the guest to the restaurant when this browser cannot delete the card", async () => {
  await act(async () => root.render(<RewardsLookup />));
  expect(host.textContent).toContain("Pide al restaurante que borre esta tarjeta.");
  expect(host.textContent).toContain(t("cardEmail.ownerRequired"));
  expect([...host.querySelectorAll("button")].some(b => b.textContent === t("cardEmail.edit"))).toBe(false);
  expect([...host.querySelectorAll("button")].some(b => b.textContent === "Borrar mi tarjeta")).toBe(false);
});

it("deletes the displayed card when authorized", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ canDelete: true, email: null, face: { printedCode: code }, restaurant: { id: "r" } }));
  await act(async () => root.render(<RewardsLookup />));
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true }));
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Borrar mi tarjeta")!.click());
  expect(fetch).toHaveBeenCalledWith("/api/rewards", expect.objectContaining({
    method: "DELETE", body: JSON.stringify({ code }),
  }));
  expect(host.textContent).toContain("Tu tarjeta se borró");
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
it("shows the active masked address and lets the owner remove it", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({
    canDelete: true, email: "d***@example.com", face: { printedCode: "K7QM-3XW9-K7P2" }, restaurant: { id: "r" },
  }));
  await act(async () => root.render(<RewardsLookup />));
  expect(host.textContent).toContain("d***@example.com");
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual(["/api/rewards"]);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ outcome: "removed" }));
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Quitar correo")!.click());
  expect(JSON.parse(vi.mocked(fetch).mock.calls[1][1]!.body as string)).toEqual({ code: "K7QM3XW9K7P2", email: null, consent: false });
  expect(host.textContent).toContain("Sin correo");
});

it("restores the same card after reload or a back navigation using only the view handle", async () => {
  const view = "1".repeat(32);
  const card = { view, face: { printedCode: code }, restaurant: { id: "r" } };
  vi.mocked(fetch).mockImplementation(async () => Response.json(card));
  await act(async () => root.render(<RewardsLookup back="/r/menu" />));
  expect(window.location.hash).toBe(`#v=${view}`);
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/r/menu");

  const restored = document.createElement("div");
  const restoredRoot = createRoot(restored);
  await act(async () => restoredRoot.render(<RewardsLookup />));
  expect(fetch).toHaveBeenLastCalledWith("/api/rewards", expect.objectContaining({ body: JSON.stringify({ view }) }));
  expect(restored.textContent).toContain("Card");
  await act(async () => restoredRoot.unmount());
});

it("surfaces an owner save refusal while the card stays available for download", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({
    canDelete: true, email: null, face: { printedCode: code }, restaurant: { id: "r" }, saveAgain: true,
  }));
  await act(async () => root.render(<RewardsLookup />));
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: t("apiErr.tooManyWait") }, { status: 429 }));
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === t("rewards.saveAgainAction"))!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("apiErr.tooManyWait"));
  expect(host.textContent).toContain("Card");
});
