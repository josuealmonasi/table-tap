// An online top-up leaves for Stripe and comes back to /rewards. What this tab
// needs to pick it up again: never the card's code, only the request's key and
// the 15-minute handle the page already keeps in its address.
const ATTEMPT = "tt-saldo-top-up";
const RETURN = "tt-saldo-return";
/** Stripe's page lives 35 minutes; past this a new one is asked for. */
const REUSE_MS = 30 * 60_000;

interface Attempt { restaurantId: string; amountCents: number; key: string; at: number }

/** A private window can refuse storage: then every try is simply a new one. */
function stored<T>(work: (tab: Storage) => T): T | null {
  try { return work(window.sessionStorage); } catch { return null; }
}

/** The same key for the same top-up, so trying again reopens the same Stripe page. */
export function topUpKey(restaurantId: string, amountCents: number): string {
  const saved = stored(tab => JSON.parse(tab.getItem(ATTEMPT) ?? "null") as Attempt | null);
  if (saved?.restaurantId === restaurantId && saved.amountCents === amountCents && Date.now() - saved.at < REUSE_MS) return saved.key;
  const key = crypto.randomUUID();
  stored(tab => tab.setItem(ATTEMPT, JSON.stringify({ restaurantId, amountCents, key, at: Date.now() } satisfies Attempt)));
  return key;
}

export const forgetTopUp = (): void => { stored(tab => tab.removeItem(ATTEMPT)); };

export const keepReturn = (view: string): void => { stored(tab => tab.setItem(RETURN, view)); };

/** The card to reopen after Stripe, once. */
export function takeReturn(): string | null {
  return stored(tab => {
    const view = tab.getItem(RETURN);
    tab.removeItem(RETURN);
    return view;
  });
}
