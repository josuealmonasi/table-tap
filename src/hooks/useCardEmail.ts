"use client";

import { useMemo, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

export interface CardEmailData { email: string | null; pending?: boolean }
async function readCardEmail(code: string): Promise<CardEmailData> {
  // A dropped connection reaches SWR's error state, which the screen explains.
  let res: Response;
  try {
    res = await fetch("/api/loyalty/card-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "read", code }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch { throw new Error("Could not read the card email"); }
  if (!res.ok) throw new Error("Could not read the card email");
  const data = await res.json();
  if (data.email !== null && typeof data.email !== "string") throw new Error("Missing card email");
  return data;
}

/** Each reader starts fresh: a cashier must never flash an owner's cached full address. */
export function useCardRead<Data>(scope: string | null, read: (scope: string) => Promise<Data>, refreshInterval = 0, group?: string) {
  const [reader] = useState(() => crypto.randomUUID());
  const { mutate: refreshReaders } = useSWRConfig();
  const result = useSWR(scope ? [scope, reader, group] : null, ([scope]) => read(scope), { refreshInterval });
  async function publish(data: Data, revalidate = false): Promise<void> {
    await result.mutate(data, { revalidate });
    // Other readers fetch their own role-filtered answer; never broadcast a typed address.
    void Promise.resolve(refreshReaders(key => Array.isArray(key) && key[1] !== reader && (group ? key[2] === group : key[0] === scope))).catch(() => undefined);
  }
  return { ...result, publish };
}

/** Keep only the server's role-filtered answer; never cache the address typed by staff. */
export function useCardEmail(code?: string | null) {
  const scope = useMemo(() => code ? crypto.randomUUID() : null, [code]);
  return useCardRead(scope, () => readCardEmail(code!), 0, "loyalty-card-email");
}
