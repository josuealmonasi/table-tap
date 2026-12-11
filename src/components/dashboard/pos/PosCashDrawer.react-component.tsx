"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import CashMovementDialog from "@/components/dashboard/cash/CashMovementDialog.react-component";
import CloseShiftDialog from "@/components/dashboard/cash/CloseShiftDialog.react-component";

interface PosCashDrawerProps {
  /** Whether a shift is open at the drawer now. */
  shiftOpen: boolean;
  currency: string;
  shiftCurrency?: string;
  shiftId?: string;
  /** Sales this device rang offline and has not sent yet. */
  heldSales?: number;
  /** Cash sales from any till waiting for a manager's review; the close refuses while any wait. */
  heldCash?: number;
  onRefresh?: () => void;
}

/**
 * The cash drawer's shift, at the till where the drawer is. With none open:
 * open one with the cash it starts with. With one open: write down cash taken
 * out, or close it with a blind count. The cashier never sees what the drawer
 * should hold until they have counted it — the register close, which they do
 * not open, is where that sum lives.
 */
export default function PosCashDrawer({ shiftOpen, currency, shiftCurrency = currency, shiftId, heldSales = 0, heldCash = 0, onRefresh }: PosCashDrawerProps) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const refresh = onRefresh ?? (() => { if (navigator.onLine !== false) router.refresh(); });
  const [dialog, setDialog] = useState<"opening" | "withdrawal" | "close" | null>(null);
  return (
    <>
      {shiftOpen && shiftCurrency !== currency && (
        <p className="tt-muted">{t("shift.currencyChanged", { currency: shiftCurrency, current: currency })}</p>
      )}
      {shiftOpen ? (
        <>
          <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" onClick={() => setDialog("withdrawal")}>
            {t("corte.addWithdrawal")}
          </button>
          {/* A shift closed with sales still on this device closes on a count
              the server cannot explain: their cash is in the drawer and not
              yet in its books. They are sent first. */}
          {/* Held cash from any till is reviewed by a manager before the
              drawer is signed. Said before the blind count, not after it. */}
          <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={heldCash > 0}
            onClick={() => (heldSales > 0 ? toast(t("pos.offlineCloseBlocked", { n: heldSales }), "error") : setDialog("close"))}>
            {t("shift.close")}
          </button>
          {heldCash > 0 && <p className="tt-muted" role="status">{t("pos.heldCashCloseBlocked", { n: heldCash })}</p>}
        </>
      ) : (
        <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" onClick={() => setDialog("opening")}>
          {t("shift.open")}
        </button>
      )}
      <CashMovementDialog
        shiftId={shiftId}
        kind={dialog === "opening" || dialog === "withdrawal" ? dialog : null}
        onClose={() => setDialog(null)}
        currency={currency}
        shiftCurrency={shiftCurrency}
        onSaved={refresh}
      />
      <CloseShiftDialog
        shiftId={shiftId}
        open={dialog === "close"}
        currency={shiftCurrency}
        onClose={() => setDialog(null)}
        onClosed={refresh}
      />
    </>
  );
}
