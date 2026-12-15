/** Indian rupees, grouped en-IN. Whole amounts omit the paise. */
export function formatInr(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const hasFraction = Math.round(Math.abs(rounded) * 100) % 100 !== 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(rounded);
}

/** Drops trailing zeros so 2.50 reads as 2.5 and 2.00 reads as 2. */
export function formatDecimal(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(2).replace(/0$/, "");
}

/** Null when there is no positive target, so a missing goal never becomes a fake 0%. */
export function progressPercent(actual: number, target: number | null): number | null {
  if (target === null || target <= 0) return null;
  return Math.round((actual / target) * 100);
}
