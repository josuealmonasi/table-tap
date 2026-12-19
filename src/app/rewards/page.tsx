import type { Metadata } from "next";
import RewardsLookup from "@/components/rewards/RewardsLookup.react-component";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import { rewardsBackPath } from "@/lib/loyalty/code";
import { SALDO_TERMS_TEXT, SALDO_TERMS_VERSION } from "@/lib/legal/saldo-terms";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { robots: { index: false, follow: false } };

// The browser consumes the legacy QR's code after middleware moves it to a fragment.
export default async function RewardsPage({
  searchParams,
}: {
  searchParams: Promise<{ back?: string; saldo?: string }>;
}) {
  const { back, saldo } = await searchParams;
  return (
    <ConfirmProvider>
      <RewardsLookup back={rewardsBackPath(back)} terms={{ version: SALDO_TERMS_VERSION, text: SALDO_TERMS_TEXT }}
        topUp={saldo === "loaded" || saldo === "cancelled" ? saldo : null} />
    </ConfirmProvider>
  );
}
