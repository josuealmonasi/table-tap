"use client";

import { useT } from "@/lib/i18n/context";

interface AdminMfaPolicyProps {
  /** `ADMIN_MFA_REQUIRED` as the server read it. */
  required: boolean;
}

/** Whether two-step verification is required of every platform admin, or optional. */
export default function AdminMfaPolicy({ required }: AdminMfaPolicyProps) {
  const t = useT();
  return (
    <div className="tt-frozen-banner tt-trial-banner" role="status" data-admin-mfa={required ? "required" : "optional"}>
      <span className="tt-frozen-text">{t(required ? "adminMfa.policyRequired" : "adminMfa.policyOptional")}</span>
    </div>
  );
}
