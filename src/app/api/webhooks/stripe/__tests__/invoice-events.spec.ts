import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "../route";

const { read, retrieve, apply } = vi.hoisted(() => ({ read: vi.fn(), retrieve: vi.fn(), apply: vi.fn() }));
vi.mock("@/lib/stripe-webhook", () => ({ readStripeEvent: read }));
vi.mock("@/lib/stripe", () => ({ stripe: { subscriptions: { retrieve } } }));
vi.mock("@/lib/subscription-sync", () => ({ applySubscription: apply }));
vi.mock("@/lib/refunds/created-fee", () => ({ enqueueCreatedFee: vi.fn() }));

const request = new NextRequest("https://tabletap.test/api/webhooks/stripe", { method: "POST" });
const sub = { id: "sub_1" };
beforeEach(() => {
  vi.clearAllMocks();
  retrieve.mockResolvedValue(sub);
});

it.each(["invoice.paid", "invoice.payment_failed", "invoice.voided"])("refreshes subscription access on %s", async type => {
  read.mockResolvedValue({ event: { type, data: { object: { parent: { subscription_details: { subscription: "sub_1" } } } } } });
  expect((await POST(request)).status).toBe(200);
  expect(retrieve).toHaveBeenCalledExactlyOnceWith("sub_1");
  expect(apply).toHaveBeenCalledExactlyOnceWith(sub);
});

it("ignores a standalone invoice", async () => {
  read.mockResolvedValue({ event: { type: "invoice.paid", data: { object: { parent: null } } } });
  expect((await POST(request)).status).toBe(200);
  expect(retrieve).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});
