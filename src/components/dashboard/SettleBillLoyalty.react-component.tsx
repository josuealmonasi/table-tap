"use client";

import AttachCard from "./loyalty/AttachCard.react-component";
import BillTicketEmail from "@/components/loyalty/BillTicketEmail.react-component";
import { useLoyaltyAttachment } from "@/hooks/useLoyaltyAttachment";

interface SettleBillLoyaltyProps {
  tableId: string | null;
  orderId: string | null;
  loyalty: boolean;
  showTicketEmail: boolean;
  disabled: boolean;
  code: string | null;
  skip: boolean;
  onAttachBusy: (busy: boolean) => void;
  onCode: (code: string | null) => void;
  onSkip: (skip: boolean) => void;
}

/** The card selector and consent read the same attachment for this open bill. */
export default function SettleBillLoyalty({
  tableId, orderId, loyalty, showTicketEmail, disabled, code, skip, onAttachBusy, onCode, onSkip,
}: SettleBillLoyaltyProps) {
  const target = tableId ? { tableId } : { orderId: orderId ?? "" };
  const attachment = useLoyaltyAttachment(loyalty || showTicketEmail ? target : null);
  return <>
    {loyalty && <AttachCard active target={target} attachment={attachment} disabled={disabled}
      onBusy={onAttachBusy} onCardCode={onCode} />}
    {showTicketEmail && <BillTicketEmail active code={code} attachment={attachment} skip={skip}
      onSkip={onSkip} disabled={disabled} />}
  </>;
}
