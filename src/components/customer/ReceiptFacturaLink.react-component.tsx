"use client";

import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n/context";
import { requestReceipt } from "@/lib/receipt-request";

interface ReceiptFacturaLinkProps {
  restaurantId: string;
  orderIds: string[];
  paymentId?: string;
}

export default function ReceiptFacturaLink({ restaurantId, orderIds, paymentId }: ReceiptFacturaLinkProps) {
  const t = useT();
  const [href, setHref] = useState<string>();
  const orderKey = orderIds.join(",");
  useEffect(() => {
    const controller = new AbortController();
    const manual = `/r/${restaurantId}/factura`;
    void requestReceipt({ orderIds: orderKey ? orderKey.split(",") : [], paymentId },
      { signal: controller.signal, factura: true }).then(({ data }) => {
      if (controller.signal.aborted) return;
      // Null is the restaurant's answer: it takes invoice requests elsewhere.
      setHref(data.facturaUrl === null ? undefined : typeof data.facturaUrl === "string" ? data.facturaUrl : manual);
    }).catch(() => {
      if (!controller.signal.aborted) setHref(manual);
    });
    return () => controller.abort();
  }, [restaurantId, orderKey, paymentId]);

  return href ? <a className="tt-btn tt-btn-outline tt-w-full" href={href}>{t("factura.title")}</a> : null;
}
