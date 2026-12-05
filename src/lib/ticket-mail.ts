import { escapeHtml } from "@/lib/html";
import { mailText } from "@/lib/mail-text";
import type { Receipt } from "@/lib/receipt";

/** The card keeps the address, so its ticket needs the card's own footer. */
export function ticketMail(
  receipt: Receipt,
  copy: { receiptFooter: string; footer: string; stopLabel: string; stop: string },
): Pick<Receipt, "text" | "html"> {
  const kept = (text: string) => text.split(copy.receiptFooter).join("");
  return {
    text: mailText([kept(receipt.text), "", copy.footer, "", `${copy.stopLabel}:`, copy.stop]),
    // The receipt's footer promises the address is not kept; the card keeps
    // it, so that line is replaced by the card's own, inside the slip.
    html: receipt.html
      .replace(/<p data-receipt-footer[^>]*>[\s\S]*?<\/p>/, "")
      .replace("<!--receipt-end-->", `<p style="margin:10px 0 0;text-align:center;font-size:12px;color:#70707a">${escapeHtml(copy.footer)} <a style="color:#0e6e6e" href="${escapeHtml(copy.stop)}">${escapeHtml(copy.stopLabel)}</a></p>`),
  };
}
