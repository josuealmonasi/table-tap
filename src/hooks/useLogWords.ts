"use client";

import { useLocale, useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { parseLogDetail } from "@/lib/log-detail";
import { legacyLogFields, logFieldWords } from "@/lib/log-field-words";

/** The parts of a log row these words are made from. */
export interface LogWordsRow {
  entity: string;
  action: string;
  detail: string | null;
  target_email?: string | null;
}

/** Cash-drawer fields recorded as bare numbers: read as money. */
const MONEY_FIELDS = ["withdrawal", "opening", "counted", "expected", "difference"] as const;

/**
 * A log row in the reader's language: what happened ("wrote off a bill") and
 * its specifics ("Table 4 · MX$120.00 · cash"). Shared by the activity log
 * and a cash shift's trail, so the same record reads the same in both.
 */
export function useLogWords(currency: string): {
  describe: (log: LogWordsRow) => string;
  specifics: (log: LogWordsRow) => string;
} {
  const t = useT();
  const { locale } = useLocale();

  /**
   * The specifics, in the reader's language: the server wrote them as fields
   * because it had no way of knowing who would read them.
   */
  const specifics = (log: LogWordsRow): string => {
    const fields = parseLogDetail(log.detail) ?? (log.entity === "settings" ? legacyLogFields(log.detail) : null);
    if (!fields) return log.detail ?? log.target_email ?? "";
    const parts: string[] = [];
    if (fields.table) parts.push(t("dash.tableN", { label: fields.table }));
    if (fields.code) parts.push(fields.code);
    if (fields.orders) parts.push(t("dash.logOrders", { n: fields.orders }));
    if (fields.amount) {
      // Older duplicate charges have no proven currency. Today's menu cannot
      // supply one, even for an activity row written before currency was saved.
      const unknown = fields.currency === "unverified" || (fields.why === "paid twice" && !fields.currency);
      parts.push(unknown ? `${Number(fields.amount).toFixed(2)} · ${t("refunds.currencyUnknown")}`
        : `${formatMoney(Number(fields.amount), fields.currency ?? currency)}${fields.currency ? ` ${fields.currency}` : ""}`);
    }
    if (fields.method) parts.push(t(`dash.pay${fields.method}`));
    if (fields.stock === "unproven") parts.push(t("menu.legacyStockUnknown"));
    if (fields.order) parts.push(`#${fields.order}`);
    // What a part-payment left behind, so the line says how much of the bill
    // this was rather than just how much changed hands.
    if (fields.left) {
      parts.push(t("dash.logLeft", { amount: formatMoney(Number(fields.left), currency) }));
    }
    for (const key of MONEY_FIELDS) {
      if (fields[key]) parts.push(`${t(`log.cashField.${key}`)} ${formatMoney(Number(fields[key]), currency)}`);
    }
    // A visit stamped by a manager with no sale behind it (review 2026-11-25).
    if (fields.override === "no sale") parts.push(t("dash.logOverride"));
    if (fields.note) parts.push(fields.note);
    if (fields.explained) parts.push(fields.explained);
    const shown = ["stock", "currency", "table", "code", "orders", "amount", "method", "order", "left", "override", "note", "explained", ...MONEY_FIELDS];
    for (const [key, value] of Object.entries(fields)) {
      // Labelled in the reader's language: an owner reads "Pagar al final: Sí",
      // never the column name it is stored under.
      if (!shown.includes(key)) parts.push(logFieldWords(key, value, t, locale));
    }
    return parts.join(" · ");
  };

  /** "wrote off a bill", "changed a setting" — in the reader's language. */
  const describe = (log: LogWordsRow): string => {
    const key = `log.${log.entity}.${log.action}`;
    const line = t(key);
    // A combination we haven't named yet reads as plain words rather than a
    // key: the log is a record first, and must never show its own internals.
    return line === key ? `${t(`log.entity.${log.entity}`)} · ${log.action}` : line;
  };

  return { describe, specifics };
}
