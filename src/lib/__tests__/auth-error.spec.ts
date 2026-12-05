import { expect, it } from "vitest";

import { authErrorKey } from "@/lib/auth-error";

import { messagesFor, translate } from "@/lib/i18n";

it("Auth codes translate while recovery hides account existence", () => {
  for (const locale of ["en", "es"] as const) {
    for (const code of ["invalid_credentials", "email_not_confirmed", "weak_password", "same_password", "session_expired", "unexpected_failure", "over_email_send_rate_limit"]) {
      const key = authErrorKey({ code })!;
      expect(translate(messagesFor(locale), key)).not.toBe(key);
    }
  }
  expect(authErrorKey({ code: "user_not_found" }, true)).toBeNull();
  // Recovery answers every provider result alike, so no address is revealed.
  expect(authErrorKey({ status: 503 }, true)).toBeNull();
  expect(authErrorKey({ status: 429, code: "over_email_send_rate_limit" }, true)).toBeNull();
});
