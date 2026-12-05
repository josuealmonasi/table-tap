import type { LogFields } from "@/lib/log-detail";
import { planLabel } from "@/lib/plan";

const TIERS = ["carta", "caja", "servicio", "casa", "grupo"];

type T = (key: string, vars?: Record<string, string | number>) => string;

/**
 * The settings route has always written `tax_pct: 16, tax_show_breakdown: true`
 * rather than `key=value` fields, and private fiscal fields as their bare
 * name. Read both, so the rows already written read as well as new ones.
 * Anything else is left alone: null means "show it as written".
 */
export function legacyLogFields(detail: string | null): LogFields | null {
  if (!detail || detail.includes("=")) return null;
  const parts = detail.split(/, (?=[a-z][a-z0-9_]*(?::|,|$))/);
  const fields: LogFields = {};
  for (const part of parts) {
    const m = /^([a-z][a-z0-9_]*)(?:: ([\s\S]*))?$/.exec(part);
    if (!m) return null;
    fields[m[1]] = m[2] ?? "";
  }
  return fields;
}

/** "tax_show_breakdown" → "Tax show breakdown": never shown raw, even before it has a label. */
function humanKey(key: string): string {
  const words = key.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * One field as the reader says it: `Desglose de IVA en el ticket: Sí`.
 * A field with no value (a private fiscal field) is just its label.
 */
export function logFieldWords(key: string, value: string, t: T, locale: string): string {
  const labelKey = `log.field.${key}`;
  const label = t(labelKey) === labelKey ? humanKey(key) : t(labelKey);
  if (value === "") return label;
  return `${label}: ${logValueWords(value, t, locale)}`;
}

function logValueWords(value: string, t: T, locale: string): string {
  // A plan move is written "carta→casa".
  if (value.includes("→")) return value.split("→").map(v => logValueWords(v, t, locale)).join(" → ");
  if (TIERS.includes(value)) return planLabel(value);
  const valueKey = `log.value.${value.replaceAll(" ", "_")}`;
  if (t(valueKey) !== valueKey) return t(valueKey);
  // An ISO timestamp or day reads as a date, on the restaurant's clock: a
  // plan extended "until the 14th" ends at 23:59 that day in Mexico City.
  if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
    const at = new Date(value.length === 10 ? `${value}T12:00:00Z` : value);
    if (!Number.isNaN(at.getTime())) {
      return at.toLocaleDateString(locale === "es" ? "es-MX" : "en-US", {
        day: "numeric", month: "short", year: "numeric", timeZone: "America/Mexico_City",
      });
    }
  }
  return value;
}
