const LEGACY_SLOT = /^tt-loyalty-redeem:([0-9A-HJKMNP-TV-Z]{12}):(\d+):(\d+)$/;

export async function migrateRedeemRequests(): Promise<void> {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  await Promise.all(keys.map(async name => {
    const match = name?.match(LEGACY_SLOT);
    if (!name || !match) return;
    const [, code, round, step] = match;
    const slot = await retrySlot(code, Number(round), Number(step));
    const key = localStorage.getItem(name);
    if (!key) return;
    if (!localStorage.getItem(slot)) localStorage.setItem(slot, key);
    localStorage.removeItem(name);
  }));
}

export interface RedemptionRequest {
  code: string;
  round: number;
  step: number;
  requestKey: string;
}

async function retrySlot(code: string, round: number, step: number): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`loyalty-redemption|${code}`));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return `tt-loyalty-redeem:${hash}:${round}:${step}`;
}

/** Keep an uncertain handover's key across retries without storing the card code. */
export async function redeemRequest(code: string, round: number, step: number): Promise<RedemptionRequest> {
  const slot = await retrySlot(code, round, step);
  const legacySlot = `tt-loyalty-redeem:${code}:${round}:${step}`;
  const legacyKey = localStorage.getItem(legacySlot);
  const requestKey = localStorage.getItem(slot) ?? legacyKey ?? crypto.randomUUID();
  // Save before sending: a dropped response must not turn a retry into a new tap.
  localStorage.setItem(slot, requestKey);
  if (legacyKey) localStorage.removeItem(legacySlot);
  return { code, round, step, requestKey };
}

export async function forgetRedeemRequest(request: RedemptionRequest): Promise<void> {
  const slot = await retrySlot(request.code, request.round, request.step);
  if (localStorage.getItem(slot) === request.requestKey) localStorage.removeItem(slot);
}
