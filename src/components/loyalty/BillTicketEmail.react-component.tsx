"use client";

import { useCardEmail } from "@/hooks/useCardEmail";
import { useLoyaltyAttachment, type LoyaltyAttachmentReader } from "@/hooks/useLoyaltyAttachment";
import { useT } from "@/lib/i18n/context";
import TicketEmailChoice from "./TicketEmailChoice.react-component";

interface BillTicketEmailProps {
  tableId?: string | null;
  orderId?: string | null;
  active: boolean;
  code?: string | null;
  skip: boolean;
  onSkip: (skip: boolean) => void;
  disabled?: boolean;
  attachment?: LoyaltyAttachmentReader;
}

/** Read this bill afresh, including a card changed on another staff screen. */
export default function BillTicketEmail({ tableId, orderId, active, skip, onSkip, disabled, code, attachment }: BillTicketEmailProps) {
  const t = useT();
  const target = tableId ? { tableId } : { orderId: orderId ?? "" };
  const localAttachment = useLoyaltyAttachment(active && !attachment ? target : null);
  const { data, error } = attachment ?? localAttachment;
  const scanned = code && (!data?.card?.suffix || code.endsWith(data.card.suffix)) ? code : null;
  const contact = useCardEmail(active && data?.card ? data.card.code || scanned : null);
  const email = contact.data ? contact.data.email : data?.card?.email;
  if (!active) return null;
  if (email) return <TicketEmailChoice email={email} skip={skip} onSkip={onSkip} disabled={disabled} />;
  if (!data || error || contact.error || (data.card && email === undefined)) return <div>
    <p className="tt-muted" role="status">{t(!data && !error ? "common.loading" : "cardEmail.readFailed")}</p>
    <label className="tt-check"><input type="checkbox" checked={skip} onChange={e => onSkip(e.target.checked)} disabled={disabled} />{t("cardEmail.skip")}</label>
  </div>;
  return null;
}
