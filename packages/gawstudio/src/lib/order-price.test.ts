import { describe, expect, test } from 'bun:test';

import { ORDER_PRICE } from './order-price.ts';

type Row = { net: number; vat: number; total: number; each: number; discounts: { id: string; amount: number }[]; before?: number; lowest?: number };
const row = (total: number, more: Partial<Row> = {}): Row => ({ net: total - 100, vat: 100, total, each: total, discounts: [], ...more });

/** Libor has both price lists and prepares in euros only; Nèro has euros only. */
const LISTS = {
  CZK: { rows: { anyone: [row(500_000), row(900_000)], libor: [row(500_000), row(900_000, { before: 1_000_000, lowest: 950_000, discounts: [{ id: 'more', amount: 100_000 }] })] }, prepared: {} },
  EUR: { rows: { anyone: [row(24_200)], libor: [row(24_200)], nero: [row(36_300)] }, prepared: { anyone: [row(48_400)], libor: [row(48_400)] } },
};

/** The order form, or the `booking` one, with the script run on it, as a page would. `kept` is what the browser remembers; `null`: it refuses to. */
function form({ lists = LISTS as Record<string, unknown>, kept = {} as Record<string, string> | null, booking = false } = {}) {
  const listeners: ((event: unknown) => void)[] = [];
  const parts: Record<string, { textContent: string; hidden: boolean }> = {};
  const part = (name: string) => (parts[name] ??= { textContent: '', hidden: false });
  const cut = { dataset: { id: 'more' }, hidden: true, lastElementChild: { textContent: '' } };
  const option = (value: string, text: string) => ({ value, text, disabled: false, dataset: {} as Record<string, string> });
  const change = (name: string) => listeners.forEach((listener) => listener({ target: { name } }));
  const time = { value: '', options: [option('', 'Choose'), option('morning', 'Morning'), option('afternoon', 'Afternoon'), option('day', 'Day')], dispatchEvent: () => change('time') };
  const order = {
    engineer: { value: '', options: [option('', 'Choose'), option('libor', 'Libor'), option('nero', 'Nèro')], dispatchEvent: () => change('engineer') },
    preprocess: { checked: false, disabled: false },
    tracks: { value: '1' },
  };
  const fields = {
    ...order,
    time: booking ? time : undefined,
    currency: Object.keys(lists).length > 1 ? { value: 'EUR' } : undefined,
  };
  const choice = { hidden: true };
  const sum = { querySelector: (name: string) => (booking && name === '.feach' ? null : part(name)), querySelectorAll: () => [cut] };
  const element = {
    elements: booking ? { time, currency: fields.currency } : fields,
    querySelector: (selector: string) => (selector === '.fsum' ? sum : choice),
    addEventListener: (_: string, listener: (event: unknown) => void) => void listeners.push(listener),
  };
  const store = {
    getItem: (key: string) => (kept ? (kept[key] ?? null) : refuse()),
    setItem: (key: string, value: string) => void (kept ? (kept[key] = value) : refuse()),
  };
  const config = { locale: 'en', currency: 'EUR', anyone: 'anyone', lists, only: { CZK: 'only in EUR', EUR: 'only in CZK' }, from: 'from {}', vat: '{} + {}', each: 'each {}', lowest: 'lowest {}' };
  new Function('document', 'localStorage', `${ORDER_PRICE}(${JSON.stringify(config)})`)({ querySelector: () => element }, store);
  return {
    choice,
    cut,
    kept,
    part,
    fields,
    engineers: () => fields.engineer.options.slice(1).map(({ text, disabled }) => `${text}${disabled ? ' (off)' : ''}`),
    set(name: 'currency' | 'engineer' | 'tracks' | 'time', value: string) {
      fields[name]!.value = value;
      change(name);
    },
    prepare() {
      fields.preprocess.checked = true;
      change('preprocess');
    },
  };
}
const refuse = (): never => {
  throw new Error('storage is off');
};
const money = (amount: number, currency: string) => new Intl.NumberFormat('en', { style: 'currency', currency }).format(amount / 100);

describe('the order form’s price', () => {
  test('starts with the lowest one in the page’s currency, and shows the choice of the other', () => {
    const f = form();
    expect(f.choice.hidden).toBe(false);
    expect(f.part('.fprice').textContent).toBe(`from ${money(24_200, 'EUR')}`);
    expect(f.engineers()).toEqual(['Libor', 'Nèro']);
  });

  test('comes from the other price list once it is chosen, never converted', () => {
    const f = form();
    f.set('engineer', 'libor');
    f.set('currency', 'CZK');
    expect(f.part('.fprice').textContent).toBe(money(500_000, 'CZK'));
    expect(f.part('.fvat').textContent).toBe(`${money(499_900, 'CZK')} + ${money(100, 'CZK')}`);
    expect(f.fields.engineer.value).toBe('libor');
    expect(f.kept).toEqual({ currency: 'CZK' });
    f.set('currency', 'EUR');
    expect(f.part('.fprice').textContent).toBe(money(24_200, 'EUR'));
  });

  test('an engineer without a price in the currency cannot be chosen, and one who was is let go', () => {
    const f = form();
    f.set('engineer', 'nero');
    expect(f.part('.fprice').textContent).toBe(money(36_300, 'EUR'));
    f.set('currency', 'CZK');
    expect(f.engineers()).toEqual(['Libor', 'Nèro · only in EUR (off)']);
    expect(f.fields.engineer.value).toBe('');
    expect(f.part('.fprice').textContent).toBe(`from ${money(500_000, 'CZK')}`);
    f.set('currency', 'EUR');
    expect(f.engineers()).toEqual(['Libor', 'Nèro']);
  });

  test('the switch works only where preparing has a price', () => {
    const f = form();
    f.set('engineer', 'libor');
    f.prepare();
    expect(f.part('.fprice').textContent).toBe(money(48_400, 'EUR'));
    f.set('currency', 'CZK');
    expect(f.fields.preprocess).toEqual({ checked: false, disabled: true });
    expect(f.part('.fprice').textContent).toBe(money(500_000, 'CZK'));
  });

  test('a discount, the price before it and the lowest one are in the chosen currency', () => {
    const f = form({ kept: { currency: 'CZK' } });
    f.set('engineer', 'libor');
    expect([f.cut.hidden, f.part('.fwas').hidden, f.part('.flow').hidden]).toEqual([true, true, true]);
    f.set('tracks', '2');
    expect([f.cut.hidden, f.part('.fwas').hidden, f.part('.flow').hidden]).toEqual([false, false, false]);
    expect(f.cut.lastElementChild.textContent).toBe(`−${money(100_000, 'CZK')}`);
    expect(f.part('.fwas s').textContent).toBe(money(1_000_000, 'CZK'));
    expect(f.part('.flow').textContent).toBe(`lowest ${money(950_000, 'CZK')}`);
  });

  test('the browser’s choice is taken up on the next page, unless it has no price list there', () => {
    expect(form({ kept: { currency: 'CZK' } }).part('.fprice').textContent).toBe(`from ${money(500_000, 'CZK')}`);
    for (const currency of ['USD', '']) expect(form({ kept: { currency } }).part('.fprice').textContent).toBe(`from ${money(24_200, 'EUR')}`);
    const one = form({ lists: { EUR: LISTS.EUR }, kept: { currency: 'CZK' } });
    expect(one.part('.fprice').textContent).toBe(`from ${money(24_200, 'EUR')}`);
    expect(one.choice.hidden).toBe(true);
  });

  test('works where the browser stores nothing', () => {
    const f = form({ kept: null });
    f.set('currency', 'CZK');
    expect(f.part('.fprice').textContent).toBe(`from ${money(500_000, 'CZK')}`);
  });
});

describe('the booking form’s price', () => {
  const LISTS = {
    CZK: { rows: { anyone: [row(387_200)], morning: [row(387_200)], afternoon: [row(387_200)] }, prepared: {} },
    EUR: { rows: { anyone: [row(16_335)], morning: [row(16_335)], afternoon: [row(16_335)], day: [row(32_670, { lowest: 30_000 })] }, prepared: {} },
  };

  test('follows the time in the chosen currency, with no engineer, songs or price per song in the form', () => {
    const f = form({ lists: LISTS, booking: true });
    expect(f.part('.fprice').textContent).toBe(`from ${money(16_335, 'EUR')}`);
    f.set('time', 'afternoon');
    expect(f.part('.fprice').textContent).toBe(money(16_335, 'EUR'));
    f.set('time', 'day');
    expect(f.part('.fprice').textContent).toBe(money(32_670, 'EUR'));
    expect(f.part('.flow')).toEqual({ hidden: false, textContent: `lowest ${money(30_000, 'EUR')}` });
  });

  test('a time without a price in the currency cannot be chosen, and one that was is let go', () => {
    const f = form({ lists: LISTS, booking: true });
    f.set('time', 'day');
    f.set('currency', 'CZK');
    expect(f.fields.time!.options.map(({ text, disabled }) => `${text}${disabled ? ' (off)' : ''}`)).toEqual(['Choose', 'Morning', 'Afternoon', 'Day · only in EUR (off)']);
    expect(f.fields.time!.value).toBe('');
    expect(f.part('.fprice').textContent).toBe(`from ${money(387_200, 'CZK')}`);
  });
});
