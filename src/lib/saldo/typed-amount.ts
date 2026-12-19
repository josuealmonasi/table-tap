/** "120", "120.5" or "1,200.50" in cents; null for anything that is not an amount. */
export function centsFrom(typed: string): number | null {
  const plain = typed.trim().replace(/,(?=\d{3}(?:\D|$))/g, "");
  return /^\d{1,7}(?:\.\d{1,2})?$/.test(plain) ? Math.round(Number(plain) * 100) : null;
}
