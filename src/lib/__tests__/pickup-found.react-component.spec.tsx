import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import type { PickupRefusal } from "@/lib/checkout/pickup";
import type { PlanLimits } from "@/lib/plan";

const es = (key: string, vars?: Record<string, string | number>): string => translate(messagesFor("es"), key, vars);
vi.mock("@/lib/i18n/context", () => ({ useT: () => es }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => async () => true }));
beforeEach(() => { vi.stubGlobal("React", React); });

const link = "https://tabletap.test/r/abc";
const card = async (over: { enabled?: boolean; allowed?: boolean; intake?: PickupRefusal | null }): Promise<string> => {
  const { default: PickupCard } = await import("@/components/dashboard/settings/PickupCard.react-component");
  return renderToStaticMarkup(
    <PickupCard settings={{ enabled: over.enabled ?? true, prepMinutes: 20, hours: null }} isOwner allowed={over.allowed ?? true}
      unlocksWith="servicio" link={link} intake={over.intake ?? null} saving={false} save={async () => true} />,
  );
};

// Owners were told customers order "from your link" and never shown the link,
// and the switch read "on" whether or not the checkout would take an order.
it("shows the link and says customers can order only when they can", async () => {
  const open = await card({});
  expect(open).toContain(link);
  expect(open).toContain(es("pickupSettings.openNow"));
  for (const [intake, key] of [["off", "offNow"], ["paused", "pausedNow"], ["closed", "closedNow"]] as const) {
    const html = await card({ intake });
    expect(html).toContain(es(`pickupSettings.${key}`));
    expect(html).not.toContain(es("pickupSettings.openNow"));
  }
});

it("shares nothing while pickup is off or the plan lacks it", async () => {
  expect(await card({ enabled: false })).not.toContain(link);
  expect(await card({ allowed: false })).not.toContain(link);
});

it("lists pickup on the plans that have it, and only on those", async () => {
  const { default: PlanTiers } = await import("@/components/dashboard/plan/PlanTiers.react-component");
  const tier = (plan: string, allows_pickup: boolean): string => renderToStaticMarkup(
    <PlanTiers current="carta" catalog={[{ plan, monthly_price: 899, order_fee: 0, max_tables: 15, max_staff: 10, allows_pickup } as PlanLimits]}
      currency="MXN" foundingNumber={null} foundersTaken={50} />);
  expect(tier("servicio", true)).toContain(es("plan.tier.pickup"));
  expect(tier("caja", false)).not.toContain(es("plan.tier.pickup"));
});
