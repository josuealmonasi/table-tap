"use client";

import { zonedInput, zonedTimestamp } from "@/lib/zoned-input";
import { zoneName } from "@/lib/timezones";
import { useState } from "react";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast";
import type { Coupon, CouponInput } from "@/hooks/useCoupons";
import {
  COUPON_PATTERN_HINT,
  couponEndsTooSoon,
  generateCouponCode,
  isValidCouponFormat,
  MAX_COUPON_PERCENT,
  normalizeCoupon,
} from "@/lib/coupons";
import { Modal } from "@/components/ui/Modal";

/** A coupon as the form shows it. */
interface CouponFields {
  code: string;
  kind: "percent" | "fixed";
  value: string;
  maxUses: string;
  minSubtotal: string;
  startsAt: string;
  endsAt: string;
  staffOnly: boolean;
}

const EMPTY: CouponFields = {
  code: "",
  kind: "percent",
  value: "",
  maxUses: "",
  minSubtotal: "",
  startsAt: "",
  endsAt: "",
  staffOnly: false,
};

/**
 * One place, because the fields are filled from it when an edit opens and
 * compared against it to decide whether anything has actually been changed
 * since.
 */
function fieldsOf(c: Coupon, timeZone: string): CouponFields {
  return {
    code: c.code,
    kind: c.kind,
    value: String(c.value),
    maxUses: c.max_uses === null ? "" : String(c.max_uses),
    minSubtotal: String(c.min_subtotal ?? 0),
    staffOnly: Boolean(c.staff_only),
    // The inputs are datetime-local, which only accepts YYYY-MM-DDTHH:mm — a
    // date-only value is rejected silently and the field comes up blank, which
    // would let a save quietly clear the coupon's schedule.
    startsAt: c.starts_at ? zonedInput(c.starts_at, timeZone) : "",
    endsAt: c.ends_at ? zonedInput(c.ends_at, timeZone) : "",
  };
}

interface CouponFormProps {
  /** The code being edited, or null for a new one. */
  editing: Coupon | null;
  currency: string;
  timeZone?: string;
  onClose: () => void;
  /** Saves it; answers the refusal, or null when it saved. */
  onSave: (input: CouponInput) => Promise<string | null>;
}

/**
 * Creating or editing a code, in a dialog — the same as products and
 * promotions. Mounted only while it is open, so every opening starts from the
 * coupon or from nothing.
 */
export default function CouponForm({
  editing,
  currency,
  timeZone = "America/Mexico_City",
  onClose,
  onSave,
}: CouponFormProps) {
  const t = useT();
  const toast = useToast();
  const [f, setF] = useState<CouponFields>(editing ? fieldsOf(editing, timeZone) : EMPTY);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof CouponFields>(key: K, value: CouponFields[K]) =>
    setF(prev => ({ ...prev, [key]: value }));

  const normalized = normalizeCoupon(f.code);
  const codeOk = isValidCouponFormat(normalized);
  // Nothing to save on an edit until a field differs from the stored coupon.
  // A new coupon has nothing to compare to, so its own required fields decide.
  const saved = editing ? fieldsOf(editing, timeZone) : EMPTY;
  const dirty = !editing || JSON.stringify(saved) !== JSON.stringify(f);
  // Preserve the original instant when an edit leaves its wall time alone.
  const start = f.startsAt === saved.startsAt ? editing?.starts_at ?? null : zonedTimestamp(f.startsAt, timeZone);
  const end = f.endsAt === saved.endsAt ? editing?.ends_at ?? null : zonedTimestamp(f.endsAt, timeZone);
  const startInvalid = Boolean(f.startsAt && !start);
  const endInvalid = Boolean(f.endsAt && !end);
  const badDateOrder = couponEndsTooSoon(start, end);
  const scheduleError = startInvalid || endInvalid ? t("coupons.invalidTime")
    : badDateOrder ? t("apiErr.couponDateOrder") : null;
  const percentTooHigh = f.kind === "percent" && Number(f.value) > MAX_COUPON_PERCENT;

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (scheduleError || percentTooHigh) return;
    setSaving(true);
    const err = await onSave({
      code: normalized,
      kind: f.kind,
      value: Number(f.value) || 0,
      maxUses: f.maxUses.trim() === "" ? null : Number(f.maxUses),
      minSubtotal: Number(f.minSubtotal) || 0,
      staffOnly: f.staffOnly,
      startsAt: start,
      endsAt: end,
    });
    setSaving(false);
    if (err) return toast(err, "error");
    toast(t(editing ? "coupons.updated" : "coupons.created"));
    onClose();
  }

  return (
    <Modal
      open
      onClose={onClose}
      maxWidth={640}
      title={
        editing ? t("common.editingNamed", { name: editing.code }) : t("coupons.newTitle")
      }
    >
      <form onSubmit={submit} className="tt-coupon-form">
        {editing ? (
          <p>{t("coupons.code")} <code>{editing.code}</code></p>
        ) : (
          <div className="tt-prodform-row">
            <input
              className="tt-input"
              style={{ flex: 1 }}
              placeholder={COUPON_PATTERN_HINT}
              aria-label={t("coupons.code")}
              value={f.code}
              onChange={e => set("code", e.target.value.toUpperCase())}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="tt-btn tt-btn-ghost tt-btn-sm"
              onClick={() => set("code", generateCouponCode())}
            >
              {t("coupons.generate")}
            </button>
          </div>
        )}

        {editing && <p className="tt-muted">{t("coupons.codeFixed")}</p>}
        {/* Every field keeps its name once it holds a value: an edit opened on
            "50 · 100 · 200" with the placeholders gone said nothing about which
            number was the discount, the cap or the minimum. */}
        <div className="tt-prodform-row">
          <label className="tt-field tt-muted" style={{ width: 160, fontSize: 13 }}>
            {t("coupons.kindLabel")}
            <select
              className="tt-input"
              value={f.kind}
              onChange={e => set("kind", e.target.value as "percent" | "fixed")}
            >
              <option value="percent">{t("coupons.kindPercent")}</option>
              <option value="fixed">{t("coupons.kindFixed")}</option>
            </select>
          </label>
          <label className="tt-field tt-muted" style={{ width: 100, fontSize: 13 }}>
            {t("coupons.valueLabel")}
            <input
              className="tt-input"
              type="number"
              min="1"
              max={f.kind === "percent" ? MAX_COUPON_PERCENT : undefined}
              aria-invalid={percentTooHigh || undefined}
              step={f.kind === "percent" ? "1" : "0.01"}
              placeholder={f.kind === "percent" ? "%" : currency}
              value={f.value}
              onChange={e => set("value", e.target.value)}
              required
            />
          </label>
          <label className="tt-field tt-muted" style={{ flex: 1, minWidth: 110, fontSize: 13 }}>
            {t("coupons.maxUsesLabel")}
            <input
              className="tt-input"
              type="number"
              min="1"
              step="1"
              placeholder={t("coupons.maxUsesPlaceholder")}
              value={f.maxUses}
              onChange={e => set("maxUses", e.target.value)}
            />
          </label>
        </div>
        {percentTooHigh && (
          <p className="tt-field-error" role="alert">{t("coupons.percentLimit", { max: MAX_COUPON_PERCENT })}</p>
        )}

        <div className="tt-prodform-row">
          <label className="tt-field tt-muted" style={{ width: 190, fontSize: 13 }}>
            {t("coupons.minSubtotalLabel")}
            <input
              className="tt-input"
              type="number"
              min="0"
              step="0.01"
              placeholder={t("coupons.minSubtotalPlaceholder")}
              value={f.minSubtotal}
              onChange={e => set("minSubtotal", e.target.value)}
            />
          </label>
          <label className="tt-field tt-muted" style={{ width: 175, fontSize: 13 }}>
            {t("coupons.startsAt")}
            <input
              className="tt-input"
              type="datetime-local"
              value={f.startsAt}
              aria-invalid={startInvalid || undefined}
              onChange={e => set("startsAt", e.target.value)}
            />
          </label>
          <label className="tt-field tt-muted" style={{ width: 175, fontSize: 13 }}>
            {t("coupons.endsAt")}
            <input
              className="tt-input"
              type="datetime-local"
              value={f.endsAt}
              aria-invalid={endInvalid || badDateOrder || undefined}
              onChange={e => set("endsAt", e.target.value)}
            />
          </label>
        </div>
        {scheduleError && <p className="tt-field-error" role="alert">{scheduleError}</p>}

        <label
          className="tt-check-row"
          style={{ marginTop: "var(--tt-space-3)", display: "flex", gap: "var(--tt-space-2)", alignItems: "flex-start" }}
        >
          <input
            type="checkbox"
            checked={f.staffOnly}
            onChange={e => set("staffOnly", e.target.checked)}
          />
          <span>
            <strong style={{ fontSize: 14 }}>{t("dash.staffOnly")}</strong>
            <span
              className="tt-muted tt-subline"
              style={{ display: "block", fontSize: 13 }}
            >
              {t("dash.staffOnlyHint")}
            </span>
          </span>
        </label>

        <p className="tt-muted">{t("coupons.timeZone", { zone: zoneName(timeZone, t) })}</p>
        {!editing && f.code && !codeOk && (
          <p className="tt-field-error" style={{ margin: 0 }}>
            {t("coupons.badFormat", { format: COUPON_PATTERN_HINT })}
          </p>
        )}

        <div className="tt-prodform-actions">
          <button
            type="submit"
            className="tt-btn tt-btn-primary tt-btn-sm"
            disabled={(!editing && !codeOk) || !f.value || !dirty || saving || Boolean(scheduleError) || percentTooHigh}
          >
            {saving
              ? t("common.saving")
              : editing
                ? t("promos.saveChanges")
                : t("coupons.addAction")}
          </button>
          <button
            type="button"
            className="tt-btn tt-btn-ghost tt-btn-sm"
            onClick={onClose}
          >
            {t("menu.cancel")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
