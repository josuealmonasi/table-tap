"use client";

import { useT } from "@/lib/i18n/context";

interface AdminMfaPolicyProps {
  /** `ADMIN_MFA_REQUIRED` as the server read it. */
  required: boolean;
}

/**
 * Whether two-step verification is required of every platform admin, or
 * optional: one line inside the two-step banner. It was a banner of its own,
 * stacked on the one that asks the admin to turn it on.
 */
export default function AdminMfaPolicy({ required }: AdminMfaPolicyProps) {
  const t = useT();
  return (
    <span className="tt-muted tt-admin-mfa-policy" data-admin-mfa={required ? "required" : "optional"}>
      {t(required ? "adminMfa.policyRequired" : "adminMfa.policyOptional")}
    </span>
  );
}
