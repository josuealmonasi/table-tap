"use client";

import { useCardRead } from "@/hooks/useCardEmail";
import type { AttachedCard } from "@/lib/loyalty/attachment";

export interface LoyaltyAttachment {
  enabled: boolean;
  card: (AttachedCard & { code?: string; email?: string | null }) | null;
}

async function read(url: string): Promise<LoyaltyAttachment> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(String(response.status));
    return await response.json();
  } catch (cause) {
    throw new Error("Could not read loyalty attachment", { cause });
  }
}

export function useLoyaltyAttachment(target: Record<string, string | boolean | undefined> | null) {
  const query = target && new URLSearchParams(Object.entries(target).map(([key, value]) => [key, String(value)]));
  return useCardRead(query ? `/api/loyalty/attach?${query}` : null, read, 10_000);
}

export type LoyaltyAttachmentReader = ReturnType<typeof useLoyaltyAttachment>;
