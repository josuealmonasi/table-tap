interface Decimal {
  units: bigint;
  scale: number;
}

/** Preserve decimal digits before doing any arithmetic on a coupon quote. */
export function couponDecimal(value: number | string): Decimal {
  const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

export function couponUnitsAt(decimal: Decimal, scale: number): bigint {
  return decimal.units * BigInt(10) ** BigInt(scale - decimal.scale);
}

/** PostgreSQL round(numeric) rounds exact halves away from zero. */
export function roundCouponCents({ units, scale }: Decimal): number {
  if (scale <= 2) return Number(couponUnitsAt({ units, scale }, 2));
  const divisor = BigInt(10) ** BigInt(scale - 2);
  const negative = units < BigInt(0);
  const magnitude = negative ? -units : units;
  const cents = (magnitude + divisor / BigInt(2)) / divisor;
  return Number(negative ? -cents : cents);
}
