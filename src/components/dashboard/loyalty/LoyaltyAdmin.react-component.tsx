"use client";

import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import { useT } from "@/lib/i18n/context";
import type { LoyaltyProgram } from "@/lib/loyalty/server";
import type { CardFace } from "@/lib/loyalty/face";
import type { QrGrid } from "@/lib/loyalty/qr-grid";
import CardDownload from "@/components/loyalty/CardDownload.react-component";
import ProgramForm from "./ProgramForm.react-component";
import ProgramStatus from "./ProgramStatus.react-component";
import CardLookup from "./CardLookup.react-component";
import StampCard from "./StampCard.react-component";
import WalletSwitch from "./WalletSwitch.react-component";

interface LoyaltyAdminProps {
  program: LoyaltyProgram;
  /** The card as a diner gets it, drawn from a sample code. */
  preview: { face: CardFace; qr: QrGrid } | null;
  /** The wallet switch as saved; null hides it (no wallet configured, or no program yet). */
  walletEnabled?: boolean | null;
}

/**
 * The visit card, run by the owner and the managers: whether it is on and what
 * that means, the program and the card it makes, and any card looked up — by
 * camera or by code — with every visit, who stamped it, and a way to stamp,
 * redeem, or take back today's stamp given by mistake.
 */
export default function LoyaltyAdmin({ program, preview, walletEnabled = null }: LoyaltyAdminProps) {
  const t = useT();
  return (
    <ConfirmProvider>
      <div className="tt-dash">
        <div className="container">
          <header className="tt-dash-head">
            <Breadcrumb trail={[{ labelKey: "nav.dashboard", href: "/dashboard" }, { labelKey: "nav.loyalty" }]} />
            {program.active && <StampCard buttonClass="tt-btn tt-btn-primary tt-btn-sm" canOverride />}
          </header>
          <ProgramStatus active={program.active} />
          {/* The program on one side; on the other what the team does every day
              — find a card, by camera or code — and the card a diner gets. On
              a phone the lookup comes before the tall picture, not after it. */}
          <div className="tt-cols">
            <ProgramForm program={program} />
            <div className="tt-loyalty-col">
              <CardLookup active={program.active} />
              {walletEnabled !== null && <WalletSwitch enabled={walletEnabled} />}
              {preview && (
                <section className="tt-section">
                  <div className="tt-section-head">
                    <h2 className="tt-serif tt-m-0">{t("loyaltyAdmin.previewTitle")}</h2>
                  </div>
                  <p className="tt-muted tt-text-13 tt-mt-0">{t("loyaltyAdmin.previewHint")}</p>
                  <div className="tt-loyalty-preview">
                    <CardDownload face={preview.face} qr={preview.qr} preview />
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      </div>
    </ConfirmProvider>
  );
}
