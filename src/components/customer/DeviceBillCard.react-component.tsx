"use client";
import { useEffect, useState } from "react";
import { readDeviceCard, type DeviceCard } from "@/lib/loyalty/device";
import { normalizeCode } from "@/lib/loyalty/code";
import AttachCard from "@/components/dashboard/loyalty/AttachCard.react-component";

interface DeviceBillCardProps {
  restaurantId: string;
  tableId: string;
  sessionId: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
}
export default function DeviceBillCard({ restaurantId, tableId, sessionId, disabled, onBusy }: DeviceBillCardProps) {
  const [card, setCard] = useState<DeviceCard>(null);
  useEffect(() => {
    setCard(readDeviceCard(restaurantId));
  }, [restaurantId]);
  if (!card || "declined" in card) return null;
  const legacyCode = "code" in card ? normalizeCode(card.code) : null;
  if ("code" in card && !legacyCode) return null;
  return <AttachCard key={sessionId} active target={{ restaurantId, tableId, sessionId }}
    deviceCode={legacyCode ?? undefined} useDeviceCard={"saved" in card} disabled={disabled} onBusy={onBusy} />;
}
