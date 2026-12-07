/** Money is integer paise everywhere; rupees exist only at the edges (forms, display). */

/** Rupees as typed (at most two decimals) → integer paise. */
export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

/** Integer paise → rupees for a form field (`1500.5`). */
export function paiseToRupees(paise: number): number {
  return paise / 100;
}

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});

/** Integer paise → `₹1,500.50` for display. */
export function formatPaise(paise: number): string {
  return inr.format(paise / 100);
}
