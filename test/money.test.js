import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTotals, lineNet, mulDivRound, parseMoney, egp } from '../dist/money.js';

test('14% VAT on a round amount', () => {
  const t = computeTotals([{ qty: 1, unit_price_cents: 10000 }]);
  assert.deepEqual(t, { subtotal_cents: 10000, vat_cents: 1400, total_cents: 11400 });
});
test('VAT rounds half up to the piaster', () => {
  assert.equal(computeTotals([{ qty: 1, unit_price_cents: 1 }]).vat_cents, 0);   // 0.14 -> 0
  assert.equal(computeTotals([{ qty: 1, unit_price_cents: 4 }]).vat_cents, 1);   // 0.56 -> 1
  assert.equal(computeTotals([{ qty: 1, unit_price_cents: 25 }]).vat_cents, 4);  // 3.5 -> 4
  assert.equal(mulDivRound(5, 1, 2), 3);
});
test('fractional quantities stay exact', () => {
  assert.equal(lineNet(12.5, 90000), 1125000);
  assert.equal(lineNet(0.333, 10000), 3330);
});
test('VAT is computed once on the invoice subtotal, not per line', () => {
  const t = computeTotals([{ qty: 1, unit_price_cents: 4 }, { qty: 1, unit_price_cents: 4 }]);
  assert.equal(t.vat_cents, 1); // 8 * 0.14 = 1.12 -> 1 (per-line rounding would give 2)
});
test('parseMoney and formatting', () => {
  assert.equal(parseMoney('12.5'), 1250);
  assert.equal(parseMoney('1000'), 100000);
  assert.throws(() => parseMoney('1.234'));
  assert.throws(() => parseMoney('-5'));
  assert.equal(egp(123456789), '1,234,567.89');
});
