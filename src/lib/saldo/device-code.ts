import { normalizeCode } from "@/lib/loyalty/code";
import { readDeviceCard } from "@/lib/loyalty/device";

/** The code of the visit card this phone keeps, or null: the diner types or scans it. */
export async function savedCardCode(restaurantId: string): Promise<string | null> {
  const card = readDeviceCard(restaurantId);
  if (!card) return null;
  if ("code" in card) return normalizeCode(card.code);
  if (!("saved" in card)) return null;
  try {
    // The phone holds only a marker; the card itself is an HttpOnly cookie.
    const response = await fetch("/api/rewards", {
      method: "POST", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device: restaurantId }),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { face?: { printedCode?: string } };
    return normalizeCode(data.face?.printedCode ?? "");
  } catch {
    return null;
  }
}
