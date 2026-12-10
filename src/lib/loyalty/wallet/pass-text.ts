// ============================================================================
// What a wallet pass says, in the diner's language, from the card's face.
//
// Both wallets draw the same words: Apple's pass and Google's object are two
// drawers of one card (`face.ts`). The code is never here — it travels only
// inside the barcode — and the card is named by its label, as on the
// dashboard (`cardLabel`).
// ============================================================================
import { messagesFor, translate, type Locale } from "@/lib/i18n";
import { ladderLines } from "@/lib/loyalty/ladder";
import type { CardFace } from "@/lib/loyalty/face";

export interface WalletCard {
  /** The card's row id: Apple's serial number, Google's object suffix. */
  cardId: string;
  restaurantId: string;
  /** `cardLabel(cardId)`: what the pass shows instead of the code. */
  label: string;
  /** The code generation this drawing is of; never shown, never sent. */
  credentialDigest: string;
  face: CardFace;
  locale: Locale;
  /** Where the barcode, the update service and the links point. */
  origin: string;
}

export interface PassText {
  description: string;
  visitsLabel: string;
  visitsValue: string;
  nextLabel: string;
  nextValue: string;
  cardLabel: string;
  howLabel: string;
  howValue: string;
  privacyLabel: string;
  privacyValue: string;
  checkAt: string;
}

export function passText(card: WalletCard): PassText {
  const messages = messagesFor(card.locale);
  const t = (key: string, vars?: Record<string, string | number>) => translate(messages, key, vars);
  const { standing, restaurantName } = card.face;
  const next = standing.next?.reward.trim() ?? "";
  const nextValue = !standing.next
    ? t("wallet.roundDone")
    : standing.ready
      ? t("wallet.readyValue", { reward: next || t("wallet.reward") })
      : next || t("wallet.reward");
  const host = card.origin.replace(/^https?:\/\//, "");
  return {
    description: t("wallet.description", { name: restaurantName }),
    visitsLabel: t("wallet.visits"),
    visitsValue: `${standing.visits} / ${standing.goal}`,
    nextLabel: t("wallet.nextReward"),
    nextValue,
    cardLabel: t("wallet.card"),
    howLabel: t("wallet.howItWorks"),
    howValue: [...ladderLines(standing.steps, t), t("wallet.howHint")].join("\n"),
    privacyLabel: t("wallet.privacyLabel"),
    privacyValue: t("wallet.privacy"),
    checkAt: t("wallet.checkAt", { site: `${host}/rewards` }),
  };
}
