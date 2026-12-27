// All money is stored as integer piasters (1 EGP = 100 piasters). No floats for money.
export const VAT_RATE_PERCENT = 14;

export interface LineInput {
  qty: number;
  unit_price_cents: number;
}

export interface Totals {
  subtotal_cents: number;
  vat_cents: number;
  total_cents: number;
}

// Round-half-up on integers: round(a * b / c) for non-negative ints.
export function mulDivRound(a: number, b: number, c: number): number {
  return Math.floor((a * b * 2 + c) / (c * 2));
}

// qty may have up to 3 decimals; we convert to thousandths to stay in integers.
export function lineNet(qty: number, unitPriceCents: number): number {
  const q = Math.round(Number(qty) * 1000);
  return mulDivRound(q, unitPriceCents, 1000);
}

export function computeTotals(items: LineInput[], ratePercent: number = VAT_RATE_PERCENT): Totals {
  const subtotal = items.reduce((s, it) => s + lineNet(it.qty, it.unit_price_cents), 0);
  const vat = mulDivRound(subtotal, ratePercent, 100);
  return { subtotal_cents: subtotal, vat_cents: vat, total_cents: subtotal + vat };
}

export const egp = (cents: number): string =>
  (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// "12.50" or 12.5 -> 1250. Throws on bad input.
export function parseMoney(v: unknown): number {
  const s = String(v).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error(`Invalid amount: ${String(v)}`);
  const [i, d = ''] = s.split('.');
  return Number(i) * 100 + Number(d.padEnd(2, '0'));
}
