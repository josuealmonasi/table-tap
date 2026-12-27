import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";

/** Every message that says an email was sent, or is on its way (owner, 2026-12-27). */
const SAYS_AN_EMAIL_IS_COMING = [
  "digest.preferenceHint", "weeklyReport.preferenceHint", "cardEmail.pending", "cardEmail.notice", "done.emailConfirmSent", "done.inviteSentTo",
  "receipt.sentBody", "pos.receiptSent", "stockEmail.pendingHint", "digestRecipients.confirmSent", "admin.tierLinkSent",
  "auth.verifyBody", "auth.verificationResent", "auth.resetSentAfter", "account.mailSent", "adminSupport.resetSent",
  "pickupReady.emailHint",
];

describe("an email that was sent", () => {
  it("comes with where to look when it cannot be seen", () => {
    for (const locale of ["es", "en"] as const) {
      const silent = SAYS_AN_EMAIL_IS_COMING.filter(key => !/spam/i.test(translate(messagesFor(locale), key)));
      expect(silent, locale).toEqual([]);
    }
  });

  // The list above is only as good as its last edit: a file that starts sending
  // mail has to be looked at, and its message added there.
  it("is sent only from the files this list was made for", () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? (name === "__tests__" ? [] : files(path)) : /\.tsx?$/.test(name) ? [path] : [];
    });
    const senders = files("src").filter(path => /\b(sendMail|sendMailBatch|resetPasswordForEmail|inviteUserByEmail)\(|updateUser\(\s*\{\s*email/.test(readFileSync(path, "utf8")));
    expect(senders.sort()).toEqual([
      "src/app/api/account/email/route.ts",
      "src/app/api/admin/restaurants/owner-reset/route.ts",
      "src/app/api/password-reset/route.ts",
      "src/app/api/receipt/route.ts",
      "src/app/api/settings/digest-recipients/route.ts",
      "src/app/api/stock-email/route.ts",
      "src/hooks/useProfile.ts",
      "src/lib/admin-tier.ts",
      "src/lib/loyalty/card-email-confirmation.ts",
      "src/lib/mail.ts",
      "src/lib/pos-receipt.ts",
      "src/lib/recovery/daily-digest.ts",
      "src/lib/recovery/pickup-ready.ts",
      "src/lib/recovery/price-notices.ts",
      "src/lib/recovery/stock-email-delivery.ts",
      "src/lib/recovery/trial-reminders.ts",
      "src/lib/recovery/weekly-report.ts",
      "src/lib/signup-confirmation.ts",
      "src/lib/staff-invite.ts",
      "src/lib/ticket-email.ts",
    ]);
  });
});
