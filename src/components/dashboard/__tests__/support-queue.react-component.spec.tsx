// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import SupportQueue from "../SupportQueue.react-component";

const { toast, refresh } = vi.hoisted(() => ({ toast: vi.fn(), refresh: vi.fn() }));
const t = (key: string, vars?: Record<string, string | number>) => translate(messagesFor("en"), key, vars);
vi.mock("@/lib/i18n/context", () => ({ useT: () => t, useLocale: () => ({ locale: "en" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => toast }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => async () => true }));

it("shows the pending return result when the refund has yet to complete", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, completed: false })));
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    const common = { currency: "MXN", tableLabel: null, createdAt: "2026-12-01T12:00:00Z" };
    await act(async () => root.render(<SupportQueue limit={100} currency="MXN" items={[
      { ...common, kind: "orderRefund", id: "r1", source: "stripe", status: "pending", amount: 50, outstandingAmount: 50, orderId: null },
      { ...common, kind: "orderRefund", id: "r2", source: "stripe", status: "review", amount: 50, outstandingAmount: 50, orderId: null },
      { ...common, kind: "orderRefund", id: "r3", source: "stripe", status: "pending", amount: 150, outstandingAmount: 60, orderId: null },
      { ...common, kind: "discount", id: "d1", code: "ABC-123", requestedBy: "waiter", amount: 20, approvalBlocker: "coupon.expired" },
    ]} />));
    const [pending, reviewed, partial, expired] = host.querySelectorAll("[data-support-item]");
    await act(async () => pending.querySelector("button")!.click());
    expect(toast).toHaveBeenCalledWith(t("returns.pending"), undefined);
    expect(refresh).toHaveBeenCalledOnce();
    expect(reviewed.querySelector("button")).toBeNull();
    expect(reviewed.textContent).toContain(t("support.managerOnly"));
    expect(partial.querySelector("button")).toBeNull();
    expect(partial.textContent).toContain(t("support.outstanding", { amount: "MX$60.00" }));
    expect(expired.textContent).toContain(t("coupon.expired"));
    expect([...expired.querySelectorAll("button")].map(button => button.textContent)).toEqual([t("support.reject")]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
