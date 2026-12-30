"use client";

import { useT } from "@/lib/i18n/context";

import type { FiscalSettings } from "@/lib/fiscal-settings";
import FiscalCard from "./fiscal-card.react-component";
import TicketFontCard from "./TicketFontCard.react-component";
import type { Restaurant } from "@/lib/types";
import type { Role } from "@/lib/membership";
import { useSettings } from "@/hooks/useSettings";
import { parseStockEmail } from "@/lib/stock-email/settings";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import OwnTerminalCard from "./OwnTerminalCard.react-component";
import PaymentsCard from "./PaymentsCard.react-component";
import CoverCard from "./CoverCard.react-component";
import InventoryCard from "./InventoryCard.react-component";
import StockEmailCard from "./StockEmailCard.react-component";
import TicketTimesCard from "./TicketTimesCard.react-component";
import { DEFAULT_TICKET_LATE_MINUTES, DEFAULT_TICKET_WARN_MINUTES } from "@/lib/ticket-wait";
import PrintingCard from "./PrintingCard.react-component";
import DigestRecipientsCard from "./DigestRecipientsCard.react-component";
import LogoCard from "./LogoCard.react-component";
import RestaurantCard from "./RestaurantCard.react-component";
import TaxCard from "./TaxCard.react-component";
import OrderingCard from "./OrderingCard.react-component";
import FacturaCard from "./FacturaCard.react-component";
import type { PickupRefusal } from "@/lib/checkout/pickup";
import PickupCard, { type PickupSettingsView } from "./PickupCard.react-component";
import type { WaitlistQr, WaitlistSettingsView } from "@/lib/waitlist";
import WaitlistCard from "./WaitlistCard.react-component";
import SupportLimitCard, { DEFAULT_SUPPORT_LIMIT } from "./SupportLimitCard.react-component";
import SaldoCard from "./SaldoCard.react-component";
import type { SaldoSettings } from "@/lib/saldo/types";

interface SettingsFormProps {
  restaurant: Restaurant;
  role: Role;
  fiscal?: FiscalSettings;
  /** Whether the plan includes paying at the end. False leaves it visible and off. */
  deferredPayAllowed?: boolean;
  /** The cheapest plan with pay-later, when this one lacks it. */
  deferredPayUnlocksWith?: string | null;
  /** Whether the plan has the register, for sales on the restaurant's own terminal. */
  registerAllowed?: boolean;
  /** The cheapest plan with the register, when this one lacks it. */
  registerUnlocksWith?: string;
  /** Whether the plan includes counting stock. */
  inventoryAllowed?: boolean;
  costsAllowed?: boolean;
  /** Whether a Stripe account is connected and charging. Decides what the diner sees. */
  cardsEnabled?: boolean;
  /** Whether a printer address has been issued. Never the address itself —
   *  it is a credential, and a page that does not receive it cannot leak it. */
  printerConfigured?: boolean;
  /** The 1st of next month while this month has card fees; null when free to change. */
  currencyLockedUntil?: string | null;
  /** Order ahead's saved settings; absent leaves the card out. */
  pickup?: PickupSettingsView;
  /** Whether the plan includes order ahead. */
  pickupAllowed?: boolean;
  /** The cheapest plan with order ahead, when this one lacks it. */
  pickupUnlocksWith?: string;
  /** The restaurant's general link, where customers order to collect. */
  pickupLink?: string;
  /** Why no pickup can be taken right now; null when it can. */
  pickupIntake?: PickupRefusal | null;
  /** The waitlist at the door; `waitlistQr` only while its QR is the printed one. */
  waitlist?: WaitlistSettingsView;
  waitlistAllowed?: boolean;
  waitlistUnlocksWith?: string;
  waitlistQr?: WaitlistQr | null;
  /** The owner's Saldo settings; absent outside the pilot while it is off. */
  saldo?: SaldoSettings;
  saldoCanEnable?: boolean;
}

/** Dashboard Settings: identity + service charge (owner), tax + pausing (owner + manager). */
export default function SettingsForm({
  restaurant,
  role,
  fiscal,
  deferredPayAllowed = false,
  deferredPayUnlocksWith = null,
  registerAllowed = false,
  registerUnlocksWith = "caja",
  inventoryAllowed = false,
  costsAllowed = false,
  cardsEnabled = false,
  printerConfigured = false,
  currencyLockedUntil = null,
  pickup,
  pickupAllowed = false,
  pickupUnlocksWith = "servicio",
  pickupLink = "",
  pickupIntake = null,
  waitlist,
  waitlistAllowed = false,
  waitlistUnlocksWith = "servicio",
  waitlistQr = null,
  saldo,
  saldoCanEnable = false,
}: SettingsFormProps) {
  const { saving, save } = useSettings();
  const t = useT();
  const isOwner = role === "owner";

  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb
            trail={[
              { labelKey: "nav.dashboard", href: "/dashboard" },
              { labelKey: "nav.settings" },
            ]}
          />
        </header>

        {/* What runs the service comes first: pausing orders, kitchen times,
            the printer, stock alerts, tax. A manager opening this mid-shift
            is looking for one of those, not for the logo. The restaurant's
            identity and payment setup follow as their own group. Each group
            is its own column block, so cards never flow across a heading. */}
        <h2 className="tt-serif tt-settings-group">{t("settingsGroups.operation")}</h2>
        <div className="tt-cols">
          <OrderingCard
            restaurant={restaurant}
            isOwner={isOwner}
            deferredPayAllowed={deferredPayAllowed}
            deferredPayUnlocksWith={deferredPayUnlocksWith}
            cardsEnabled={cardsEnabled}
            saving={saving}
            save={save}
          />

          {/* Order ahead: the owner's hours, the floor's switch and time. */}
          {pickup && (
            <PickupCard
              settings={pickup}
              isOwner={isOwner}
              allowed={pickupAllowed}
              unlocksWith={pickupUnlocksWith}
              link={pickupLink}
              intake={pickupIntake}
              saving={saving}
              save={save}
            />
          )}
          {waitlist && (
            <WaitlistCard
              settings={waitlist}
              restaurantName={restaurant.name}
              qr={waitlistQr}
              allowed={waitlistAllowed}
              unlocksWith={waitlistUnlocksWith}
              isOwner={isOwner}
              saving={saving}
              save={save}
            />
          )}
          {isOwner && saldo && <SaldoCard settings={saldo} canEnable={saldoCanEnable} />}

          {/* The floor's: how long the kitchen should take before a ticket
              warns, on the board everyone in the kitchen is watching. */}
          <TicketTimesCard
            warn={restaurant.ticket_warn_minutes ?? DEFAULT_TICKET_WARN_MINUTES}
            late={restaurant.ticket_late_minutes ?? DEFAULT_TICKET_LATE_MINUTES}
            save={save}
          />

          {/* The manager's as well: the kitchen printer is floor equipment, and
              whoever is running the shift is who turns it off when it jams. */}
          <PrintingCard
            autoPrint={restaurant.auto_print_kitchen === true}
            tillPrint={restaurant.print_ticket_at_till === true}
            hasToken={printerConfigured}
            saving={saving}
            save={save}
          />

          {/* The manager's too. Running out of a dish is the floor's problem
              before it is the owner's, and they are who reorders. */}
          <InventoryCard
            alertsEnabled={restaurant.low_stock_alerts_enabled === true}
            threshold={restaurant.low_stock_threshold ?? 5}
            allowed={inventoryAllowed}
            saving={saving}
            save={save}
          />

          {(isOwner || role === "manager") && (inventoryAllowed || costsAllowed || parseStockEmail(restaurant.stock_email)?.enabled) && (
            <StockEmailCard productsAllowed={inventoryAllowed} ingredientsAllowed={costsAllowed} />
          )}

          <TaxCard restaurant={restaurant} saving={saving} save={save} />

          <FacturaCard enabled={restaurant.factura_requests_enabled !== false} contact={restaurant.factura_contact ?? ""}
            saving={saving} save={save} />
        </div>

        {isOwner && (
          <>
            <h2 className="tt-serif tt-settings-group">{t("settingsGroups.restaurant")}</h2>
            <div className="tt-cols">
              <RestaurantCard restaurant={restaurant} saving={saving} save={save} currencyLockedUntil={currencyLockedUntil} />
              {fiscal && <FiscalCard fiscal={fiscal} saving={saving} save={save} />}
              <TicketFontCard font={restaurant.ticket_font} saving={saving} save={save} />
              <SupportLimitCard limit={restaurant.support_limit ?? DEFAULT_SUPPORT_LIMIT} currency={restaurant.currency} saving={saving} save={save} />
              <LogoCard restaurant={restaurant} />
              <CoverCard restaurant={restaurant} />
              <PaymentsCard />
              <OwnTerminalCard registerAllowed={registerAllowed} tablesAllowed={deferredPayAllowed} unlocksWith={registerUnlocksWith} />
              <DigestRecipientsCard />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
