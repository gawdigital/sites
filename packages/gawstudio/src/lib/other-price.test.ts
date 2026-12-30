import { expect, test } from 'bun:test';

import { OTHER_PRICE } from './other-price.ts';
import { grossOfNet, netOfGross } from './server/shared/money.ts';

/** Runs the script on a form of one price, as a page would, and gives what it wrote beside it. */
function written(typed: string, withVat: boolean, rate = 2100): string {
  const listeners: (() => void)[] = [];
  const out = { dataset: { price: 'price:mix:EUR', currency: 'EUR' }, textContent: 'as the server wrote it' };
  const form = {
    elements: { vat: { checked: withVat }, 'price:mix:EUR': { value: typed } },
    querySelectorAll: () => [out],
    addEventListener: (_: string, listener: () => void) => void listeners.push(listener),
  };
  const config = { rate, locale: 'en', net: '{} net', gross: '{} gross' };
  new Function('document', OTHER_PRICE.replace('%VAT%', JSON.stringify(config)))({ querySelector: () => form });
  expect(listeners).toHaveLength(2);
  return out.textContent;
}

const text = (amount: number) => new Intl.NumberFormat('en', { style: 'currency', currency: 'EUR' }).format(amount / 100);

test('the script rounds as the server does', () => {
  for (const rate of [2100, 1200, 1050]) {
    for (let amount = 1; amount < 4_000; amount += 7) {
      expect(written(`${amount / 100}`, false, rate)).toBe(`${text(grossOfNet(amount, rate))} gross`);
      expect(written(`${amount / 100}`, true, rate)).toBe(`${text(netOfGross(amount, rate))} net`);
    }
  }
});

test('it reads what the server reads, and says nothing beside anything else', () => {
  expect(written(' 1 200,5 ', false)).toBe('€1,452.61 gross');
  expect(written('0,01', true)).toBe('€0.01 net');
  for (const typed of ['', '0', 'x', '-1', '1.234', '1,2,3']) expect(written(typed, false)).toBe('');
});
