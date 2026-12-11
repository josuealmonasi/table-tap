import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { CFDI_INVOICE_USES, CFDI_REGIMES } from "@/lib/cfdi-catalogs";
import { useT } from "@/lib/i18n/context";
import { Skeleton } from "@/components/ui/Skeleton.react-component";

export const facturaStack = { display: "grid", gap: "var(--tt-space-3)", minWidth: 0 };

interface FieldProps extends ComponentPropsWithoutRef<"input"> {
  name: string;
  error?: string;
  options?: ReactNode;
}

function Field({ name, error, options, ...input }: FieldProps) {
  const t = useT();
  const control = {
    id: `factura-${name}`, name, className: "tt-input", style: { minWidth: 0, minHeight: 44 },
    "aria-invalid": Boolean(error), "aria-describedby": error ? `factura-${name}-error` : undefined,
  };
  return <div className="tt-field">
    <label className="tt-mod-label" htmlFor={control.id}>{t(`factura.${name}`)}</label>
    {options
      ? <select {...control} defaultValue={name === "currency" ? "MXN" : ""} required>
        {name !== "currency" && <option value="" disabled>{t("factura.select")}</option>}
        {options}
      </select>
      : <input {...control} required={name !== "email"} {...input} />}
    {error && <span id={control["aria-describedby"]} className="tt-field-error">{t(error)}</span>}
  </div>;
}

interface FacturaFieldsProps {
  manual: boolean;
  errors: Record<string, string>;
}

const fiscalFields = ["rfc", "legalName", "fiscalCp", "regimen", "uso", "email"] as const;

export function FacturaFields({ manual, errors }: FacturaFieldsProps) {
  const t = useT();
  return <>
    {manual && <>
      <Field name="folio" maxLength={64} error={errors.folio} />
      <Field name="purchaseDate" type="date" error={errors.purchaseDate} />
      <Field name="amount" inputMode="decimal" maxLength={12} error={errors.amount} />
      <Field name="currency" error={errors.currency} options={<><option>MXN</option><option>USD</option></>} />
    </>}
    <Field name="rfc" maxLength={13} autoCapitalize="characters" spellCheck={false} error={errors.rfc} />
    <Field name="legalName" maxLength={300} autoComplete="organization" error={errors.legalName} />
    <Field name="fiscalCp" maxLength={5} inputMode="numeric" autoComplete="postal-code" error={errors.fiscalCp} />
    <Field name="regimen" error={errors.regimen} options={CFDI_REGIMES.map(code =>
      <option key={code} value={code}>{code} · {t(`factura.regimes.${code}`)}</option>)} />
    <Field name="uso" error={errors.uso} options={CFDI_INVOICE_USES.map(code =>
      <option key={code} value={code}>{code} · {t(`factura.uses.${code}`)}</option>)} />
    <Field name="email" type="email" maxLength={254} autoComplete="email" error={errors.email} />
  </>;
}

export function FacturaSkeleton() {
  return <div aria-hidden="true" style={facturaStack}>
    <div style={facturaStack}>
      <Skeleton width="58%" height="1.5rem" />
      <Skeleton width="52%" height="1.25rem" />
      <Skeleton width="64%" height="1.25rem" />
      <Skeleton width="47%" height="1.25rem" />
    </div>
    {fiscalFields.map(field => <div key={field} className="tt-field">
      <Skeleton width="40%" height="1.25rem" />
      <Skeleton height={44} />
    </div>)}
    <Skeleton height={44} />
  </div>;
}
