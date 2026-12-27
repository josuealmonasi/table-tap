import { FISCAL_COLUMNS, type FiscalSettings } from "@/lib/fiscal-settings";
import { unwrap } from "@/lib/ordering-data";
import { requireManager } from "@/lib/page-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { can, cheapestWith } from "@/lib/plan";
import { allPlans, getPlan } from "@/lib/plan-server";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import SettingsForm from "@/components/dashboard/settings/SettingsForm.react-component";
import type { MenuSchedule } from "@/lib/menu-schedule";
import { pickupIntake } from "@/lib/checkout/pickup";
import { pageOrigin } from "@/lib/page-origin";
import { PICKUP_PREP_DEFAULT } from "@/lib/pickup-limits";
import { saldoPilotAllows } from "@/lib/saldo/pilot";
import { SALDO_CAP_KEYS } from "@/lib/saldo/caps";
import { readWaitlistSettings, waitlistQr } from "@/lib/waitlist-server";
import { SALDO_PILOT_CAPS, type SaldoSettings } from "@/lib/saldo/types";

export const dynamic = "force-dynamic";

// /dashboard/settings — owners edit everything; managers edit the operational
// bits (tax and order pausing). Kitchen/waiter don't reach it.
export default async function SettingsPage() {
  const membership = await requireManager();

  // Letting the food out before it is paid for comes with the plan. The switch
  // is shown anyway, off and saying what unlocks it: hiding it leaves the owner
  // hunting for an option that exists and nobody named.
  const plan = await getPlan(membership.restaurant.id);
  const deferredPay = plan ? can(plan.limits, "deferredPayment") : false;
  // And named: "comes with Servicio", with the way to get it, not a grey line
  // under a dead switch — a customer on the free plan read the switch as broken.
  const deferredPayUnlocksWith = deferredPay
    ? null
    : (cheapestWith(await allPlans(), "deferredPayment", plan?.limits)?.plan ?? "servicio");

  // The register is where a sale on the restaurant's own terminal is recorded.
  const register = plan ? can(plan.limits, "pos") : false;
  const registerUnlocksWith = register
    ? "caja"
    : (cheapestWith(await allPlans(), "pos", plan?.limits)?.plan ?? "caja");

  // Counting stock is a paid feature. Shown on every plan and switched off on
  // the free one, so the owner can see what upgrading buys them.
  const inventory = plan ? can(plan.limits, "inventory") : false;

  // The same thing the diner's menu computes, so Settings can tell the owner
  // exactly what their customer is seeing. Without this they turned on "pay at
  // the end" and nobody warned them online payment did not exist.
  const cardsEnabled = Boolean(
    membership.restaurant.stripe_account_id && membership.restaurant.stripe_charges_enabled,
  );

  // Whether a printer address exists — never the address. It is the printer's
  // whole credential, so the page is told yes-or-no and the value only ever
  // travels in the response to somebody who pressed the button asking for it.
  // A failed read is not a printer that was never set up: that answer invites
  // the owner to set it up again, which issues a new token and cuts off the
  // printer that works.
  const printer = unwrap<{ print_token: string | null }>(
    await createAdminClient()
      .from("restaurants")
      .select("print_token")
      .eq("id", membership.restaurant.id)
      .maybeSingle(),
    "the printer",
  );
  const printerConfigured = Boolean(printer?.print_token);

  // Card fees this month were counted in this currency, and the ceiling has
  // none: the currency changes from the 1st (the database refuses it before).
  const locked = await createAdminClient().rpc("currency_locked_until", { p_restaurant: membership.restaurant.id });
  if (locked.error) throw new Error(`Could not read the currency lock: ${locked.error.message}`);
  const currencyLockedUntil = typeof locked.data === "string" ? locked.data : null;

  // Private columns are read with the admin client only for the owner.
  // A failed read must not become an empty form that overwrites saved data.
  const fiscal = membership.role === "owner"
    ? unwrap<FiscalSettings>(
      await createAdminClient().from("restaurants").select(FISCAL_COLUMNS)
        .eq("id", membership.restaurant.id).single(),
      "the restaurant fiscal settings",
    )
    : undefined;

  if (membership.role === "owner" && !fiscal) throw new Error("Missing restaurant fiscal settings");

  // Order ahead lives in its own server-only table; no row means off. Read
  // on every tier, so a switch left on after a downgrade can still be seen
  // and turned off. A failed read throws rather than showing it off.
  const pickupAllowed = plan ? can(plan.limits, "pickup") : false;
  const pickupUnlocksWith = pickupAllowed
    ? "servicio"
    : (cheapestWith(await allPlans(), "pickup", plan?.limits)?.plan ?? "servicio");
  const pickupRow = await createAdminClient().from("restaurant_pickup_settings")
    .select("enabled, prep_minutes, hours").eq("restaurant_id", membership.restaurant.id).maybeSingle();
  if (pickupRow.error) throw new Error(`Could not read the pickup settings: ${pickupRow.error.message}`);
  const pickup = {
    enabled: pickupRow.data?.enabled === true,
    prepMinutes: Number(pickupRow.data?.prep_minutes) || PICKUP_PREP_DEFAULT,
    hours: (pickupRow.data?.hours as MenuSchedule | null | undefined) ?? null,
  };
  // On is not open: asked of the same function checkout asks, so the card
  // never says customers can order when the checkout would refuse them.
  const pickupNow = pickup.enabled && pickupAllowed
    ? await pickupIntake(createAdminClient(), membership.restaurant.id)
    : null;

  // The waitlist, in its own table as well. Its printed QR is drawn here; the
  // one that changes is shown by the team, never from Settings.
  const waitlist = await readWaitlistSettings(membership.restaurant.id);
  const waitlistAllowed = plan ? can(plan.limits, "waitlist") : false;
  const waitlistUnlocksWith = waitlistAllowed
    ? "servicio"
    : (cheapestWith(await allPlans(), "waitlist", plan?.limits)?.plan ?? "servicio");
  const waitlistPrinted = waitlistAllowed && waitlist.enabled && waitlist.qrMode === "printed"
    ? await waitlistQr(membership.restaurant.id, await pageOrigin()) : null;

  // Saldo: the owner's, shown in the pilot, or wherever it is still on so it
  // can be switched off. No row means off, with the pilot's limits.
  const saldoCanEnable = membership.role === "owner" && saldoPilotAllows(membership.restaurant.id)
    && membership.restaurant.currency === "MXN" && Boolean(plan && can(plan.limits, "saldo"));
  let saldo: SaldoSettings | undefined;
  if (membership.role === "owner") {
    const row = await createAdminClient().from("saldo_settings").select(["enabled", ...SALDO_CAP_KEYS].join(", "))
      .eq("restaurant_id", membership.restaurant.id).maybeSingle<SaldoSettings>();
    if (row.error) throw new Error(`Could not read the saldo settings: ${row.error.message}`);
    if (saldoCanEnable || row.data?.enabled) saldo = row.data ?? { enabled: false, ...SALDO_PILOT_CAPS };
  }

  // ConfirmProvider so the coupons panel can ask before deleting a code.
  return (
    <ConfirmProvider>
      <SettingsForm
        restaurant={membership.restaurant}
        role={membership.role}
        {...(membership.role === "owner" ? { fiscal: fiscal ?? undefined } : {})}
        deferredPayAllowed={deferredPay}
        deferredPayUnlocksWith={deferredPayUnlocksWith}
        registerAllowed={register}
        registerUnlocksWith={registerUnlocksWith}
        inventoryAllowed={inventory}
        costsAllowed={plan ? can(plan.limits, "costs") : false}
        cardsEnabled={cardsEnabled}
        printerConfigured={printerConfigured}
        currencyLockedUntil={currencyLockedUntil}
        pickup={pickup}
        pickupAllowed={pickupAllowed}
        pickupUnlocksWith={pickupUnlocksWith}
        pickupLink={`${await pageOrigin()}/r/${membership.restaurant.id}`}
        pickupIntake={pickupNow}
        waitlist={waitlist}
        waitlistAllowed={waitlistAllowed}
        waitlistUnlocksWith={waitlistUnlocksWith}
        waitlistQr={waitlistPrinted}
        saldo={saldo}
        saldoCanEnable={saldoCanEnable}
      />
    </ConfirmProvider>
  );
}
