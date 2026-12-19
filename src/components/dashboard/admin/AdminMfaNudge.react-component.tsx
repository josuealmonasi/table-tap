"use client";

import Link from "next/link";
import { useT } from "@/lib/i18n/context";
import AdminMfaPolicy from "./AdminMfaPolicy.react-component";

interface AdminMfaNudgeProps {
  /** `ADMIN_MFA_REQUIRED` as the server read it. */
  required: boolean;
}

/** Shown on the console until the platform admin turns on two-step verification. */
export default function AdminMfaNudge({ required }: AdminMfaNudgeProps) {
  const t = useT();
  return (
    <div className="tt-frozen-banner tt-trial-banner" role="status">
      <span className="tt-frozen-text tt-admin-mfa-text">
        {t("adminMfa.nudge")}
        <AdminMfaPolicy required={required} />
      </span>
      <Link href="/dashboard/admin/mfa" className="tt-btn tt-btn-sm tt-btn-primary">{t("adminMfa.turnOn")}</Link>
    </div>
  );
}
