import { describe, expect, test } from 'bun:test';

import { DAY_TIMES } from './day-times.ts';
import { ORDER_PRICE } from './order-price.ts';

type Row = { net: number; vat: number; total: number; each: number; discounts: { id: string; amount: number }[]; before?: number; lowest?: number };
const row = (total: number, more: Partial<Row> = {}): Row => ({ net: total - 100, vat: 100, total, each: total, discounts: [], ...more });

/** Libor has both price lists and prepares in euros only; Nèro has euros only. */
const LISTS = {
  CZK: { rows: { anyone: [row(500_000), row(900_000)], libor: [row(500_000), row(900_000, { before: 1_000_000, lowest: 950_000, discounts: [{ id: 'more', amount: 100_000 }] })] }, prepared: {} },
  EUR: { rows: { anyone: [row(24_200)], libor: [row(24_200)], nero: [row(36_300)] }, prepared: { anyone: [row(48_400)], libor: [row(48_400)] } },
};

/** The order form, or the `booking` one, with the script run on it, as a page would. `kept` is what the browser remembers; `null`: it refuses to. */
function form({ lists = LISTS as Record<string, unknown>, kept = {} as Record<string, string> | null, booking = false, days = undefined as Record<string, unknown> | undefined, timeless = false, sold = ['morning', 'afternoon', 'day'], rental = undefined as string | undefined } = {}) {
  const listeners: { listener: (event: unknown) => void; capture: boolean }[] = [];
  const send = (target: unknown) => [...listeners].sort((a, b) => Number(b.capture) - Number(a.capture)).forEach(({ listener }) => listener({ target }));
  const parts: Record<string, { textContent: string; hidden: boolean }> = {};
  const part = (name: string) => (parts[name] ??= { textContent: '', hidden: false });
  const cut = { dataset: { id: 'more' }, hidden: true, lastElementChild: { textContent: '' } };
  const option = (value: string, text: string) => ({ value, text, disabled: false, dataset: {} as Record<string, string> });
  const change = (name: string) => send(name === 'date' ? date : { name, value: name === 'time' ? tiles.find(({ checked }) => checked)?.value : '' });
  const tile = (value: string) => ({ value, checked: false, disabled: false, dataset: {} as Record<string, string>, nextElementSibling: { lastElementChild: { textContent: '' } } });
  const tiles = timeless ? [] : booking ? sold.map(tile) : [];
  const date = { value: '', problem: '', described: 'st-date', getAttribute: () => date.described, setAttribute: (_: string, text: string) => void (date.described = text), setCustomValidity: (text: string) => void (date.problem = text) };
  const order = {
    engineer: { value: '', options: [option('', 'Choose'), option('libor', 'Libor'), option('nero', 'Nèro')], dispatchEvent: () => change('engineer') },
    preprocess: { checked: false, disabled: false },
    tracks: { value: '1' },
  };
  const fields = {
    ...order,
    currency: Object.keys(lists).length > 1 ? { value: 'EUR' } : undefined,
    rental: rental === undefined ? undefined : { value: rental },
  };
  const choice = { hidden: true };
  const sum = { hidden: false, querySelector: (name: string) => (booking && name === '.feach' ? null : part(name)), querySelectorAll: () => [cut] };
  const element = {
    dispatchEvent: () => send(element),
    elements: booking ? { date: days && date, currency: fields.currency, rental: fields.rental } : fields,
    querySelector: (selector: string) => (selector === '.fsum' ? sum : selector === '.fday' ? part('.fday') : choice),
    querySelectorAll: () => tiles,
    addEventListener: (_: string, listener: (event: unknown) => void, capture = false) => void listeners.push({ listener, capture }),
  };
  const store = {
    getItem: (key: string) => (kept ? (kept[key] ?? null) : refuse()),
    setItem: (key: string, value: string) => void (kept ? (kept[key] = value) : refuse()),
  };
  const config = { locale: 'en', currency: 'EUR', anyone: 'anyone', lists, only: { CZK: 'only in EUR', EUR: 'only in CZK' }, unsold: 'not sold', from: 'from {}', vat: '{} + {}', each: 'each {}', lowest: 'lowest {}' };
  const texts = { locale: 'en', days, taken: 'taken', pending: 'pending', full: 'full, try {}', held: 'held, try {}', none: 'all full', range: 'out of range' };
  new Function('document', 'localStorage', `${ORDER_PRICE}(${JSON.stringify(config)})`)({ querySelector: () => element }, store);
  if (booking && !timeless) new Function('document', `${DAY_TIMES}(${JSON.stringify(texts)})`)({ querySelector: () => element });
  return {
    choice,
    sum,
    cut,
    kept,
    part,
    fields,
    engineers: () => fields.engineer.options.slice(1).map(({ text, disabled }) => `${text}${disabled ? ' (off)' : ''}`),
    set(name: 'currency' | 'engineer' | 'tracks' | 'time' | 'rental', value: string) {
      if (name === 'time') for (const each of tiles) each.checked = each.value === value;
      else fields[name]!.value = value;
      change(name);
    },
    date,
    pick(day: string) {
      date.value = day;
      change('date');
    },
    times: () => tiles.map(({ value, disabled, nextElementSibling }) => [value, nextElementSibling.lastElementChild.textContent, disabled ? '(off)' : ''].filter(Boolean).join(' ')),
    whys: () => tiles.map(({ dataset }) => dataset.why),
    time: () => tiles.find(({ checked }) => checked)?.value,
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
    expect(f.times()).toEqual(['morning', 'afternoon', 'day only in EUR (off)']);
    expect(f.time()).toBeUndefined();
    expect(f.part('.fprice').textContent).toBe(`from ${money(387_200, 'CZK')}`);
  });
});

describe('the choice of an engineer', () => {
  const LISTS = {
    CZK: { rows: { anyone: [row(387_200)], morning: [row(387_200)], day: [row(774_400)] }, prepared: {} },
    EUR: { rows: { anyone: [row(16_335)], morning: [row(16_335)], day: [row(32_670)], 'rental-anyone': [row(9_075)], 'rental-morning': [row(9_075)] }, prepared: {} },
  };
  const booking = (rental: string) => form({ lists: LISTS, booking: true, sold: ['morning', 'day'], rental });

  test('changes the price of the same time, and the lowest one', () => {
    const f = booking('');
    f.set('time', 'morning');
    expect(f.part('.fprice').textContent).toBe(money(16_335, 'EUR'));
    f.set('rental', 'rental-');
    expect(f.time()).toBe('morning');
    expect(f.part('.fprice').textContent).toBe(money(9_075, 'EUR'));
    expect(booking('rental-').part('.fprice').textContent).toBe(`from ${money(9_075, 'EUR')}`);
  });

  test('turns off what is not sold that way, for good or in this currency', () => {
    const f = booking('rental-');
    expect(f.times()).toEqual(['morning', 'day not sold (off)']);
    f.set('currency', 'CZK');
    expect(f.times()).toEqual(['morning only in EUR (off)', 'day not sold (off)']);
    expect(f.sum.hidden).toBe(true);
    f.set('rental', '');
    expect(f.times()).toEqual(['morning', 'day']);
    expect(f.sum.hidden).toBe(false);
  });
});

describe('the days of the booking form', () => {
  const rows = { anyone: [row(16_335)], morning: [row(16_335)], afternoon: [row(16_335)], day: [row(32_670)] };
  const LISTS = { CZK: { rows: { anyone: [row(387_200)], morning: [row(387_200)], afternoon: [row(387_200)] }, prepared: {} }, EUR: { rows, prepared: {} } };
  const ALL = { morning: 'taken', afternoon: 'taken', day: 'taken' };
  const days = { from: '2027-01-05', to: '2027-01-12', taken: { '2027-01-06': { morning: 'pending', day: 'taken' }, '2027-01-07': ALL, '2027-01-08': ALL, '2027-01-11': ALL } };
  const booking = () => form({ lists: LISTS, booking: true, days });

  test('a time that is taken on the chosen day cannot be chosen, and another day gives it back', () => {
    const f = booking();
    expect(f.times()).toEqual(['morning', 'afternoon', 'day']);
    f.pick('2027-01-06');
    expect(f.times()).toEqual(['morning pending (off)', 'afternoon', 'day taken (off)']);
    expect(f.whys()).toEqual(['pending', '', 'taken']);
    expect(f.date.problem).toBe('');
    f.pick('2027-01-05');
    expect(f.times()).toEqual(['morning', 'afternoon', 'day']);
  });

  test('a chosen time is let go when the day changes to one where it is taken, and kept otherwise', () => {
    const f = booking();
    f.set('time', 'afternoon');
    f.pick('2027-01-06');
    expect(f.time()).toBe('afternoon');
    f.pick('2027-01-07');
    expect(f.time()).toBeUndefined();
    expect(f.part('.fprice').textContent).toStartWith('from');
  });

  test('a full day is not valid and names the nearest free one, before or after it', () => {
    const f = booking();
    f.pick('2027-01-07');
    expect(f.date.problem).toBe('full, try Wednesday, January 6');
    expect(f.part('.fday').textContent).toBe(f.date.problem);
    expect(f.date.described).toBe('st-date fday');
    f.pick('2027-01-08');
    expect(f.date.problem).toBe('full, try Saturday, January 9');
    f.pick('2027-01-09');
    expect(f.part('.fday').textContent).toBe('');
    expect(f.date.problem).toBe('');
  });

  test('a day outside the range is said to be, and offers no time', () => {
    const f = booking();
    f.pick('2027-01-13');
    expect(f.date.problem).toBe('out of range');
    expect(f.times().every((time) => time.endsWith('(off)'))).toBe(true);
    f.pick('');
    expect(f.date.problem).toBe('');
    expect(f.times()).toEqual(['morning', 'afternoon', 'day']);
  });

  test('a time that is free but has no price in the currency stays off, and the day is full only when nothing is left', () => {
    const f = booking();
    f.set('currency', 'CZK');
    f.pick('2027-01-05');
    expect(f.times()).toEqual(['morning', 'afternoon', 'day only in EUR (off)']);
    expect(f.date.problem).toBe('');
    f.set('currency', 'EUR');
    expect(f.times()).toEqual(['morning', 'afternoon', 'day']);
  });

  test('a time blocked for one of the two ways is off only for it, also after the way changes', () => {
    const sold = Object.fromEntries(Object.entries(LISTS.EUR.rows).flatMap(([key, rows]) => [[key, rows], [`rental-${key}`, rows]]));
    const f = form({ lists: { CZK: { rows: sold, prepared: {} }, EUR: { rows: sold, prepared: {} } }, booking: true, rental: '', days: { from: '2027-01-04', to: '2027-01-08', taken: { '2027-01-05': { 'rental-morning': 'taken', 'rental-day': 'taken' }, '2027-01-06': { 'rental-morning': 'taken', 'rental-afternoon': 'taken', 'rental-day': 'taken' } } } });
    f.pick('2027-01-05');
    f.set('time', 'morning');
    expect([f.whys(), f.time()]).toEqual([['', '', ''], 'morning']);
    f.set('rental', 'rental-');
    expect([f.whys(), f.time()]).toEqual([['taken', '', 'taken'], undefined]);
    f.set('rental', '');
    expect([f.whys(), f.time()]).toEqual([['', '', ''], 'morning']);
    f.pick('2027-01-06');
    expect(f.date.problem).toBe('');
    f.set('rental', 'rental-');
    expect(f.date.problem).toContain('full');
    f.set('rental', '');
    expect(f.date.problem).toBe('');
  });

  test('a day with only something not confirmed left says so', () => {
    const f = form({ lists: LISTS, booking: true, days: { ...days, taken: { ...days.taken, '2027-01-07': { ...ALL, afternoon: 'pending' } } } });
    f.pick('2027-01-07');
    expect(f.date.problem).toBe('held, try Wednesday, January 6');
    const none = form({ lists: LISTS, booking: true, days: { from: '2027-01-07', to: '2027-01-07', taken: { '2027-01-07': { ...ALL, day: 'pending' } } } });
    none.pick('2027-01-07');
    expect(none.date.problem).toBe('all full');
  });

  test('a day being typed says nothing of the years it passes through, and gives the chosen time back', () => {
    const f = booking();
    f.set('time', 'afternoon');
    for (const typed of ['0002-01-05', '0020-01-05', '0202-01-05']) {
      f.pick(typed);
      expect(f.date.problem).toBe('');
      expect(f.time()).toBe('afternoon');
    }
    f.pick('2027-01-01');
    expect([f.date.problem, f.time()]).toEqual(['out of range', undefined]);
    f.pick('2027-01-05');
    expect([f.date.problem, f.time()]).toEqual(['', 'afternoon']);
    expect(f.part('.fprice').textContent).toBe(money(16_335, 'EUR'));
  });

  test('the only time that is sold is chosen when it is ticked, not before', () => {
    const f = form({ lists: { EUR: { rows: { anyone: [row(16_335)], day: [row(32_670)] }, prepared: {} } }, booking: true, days, sold: ['day'] });
    expect(f.part('.fprice').textContent).toStartWith('from');
    f.set('time', 'day');
    expect(f.part('.fprice').textContent).toBe(money(32_670, 'EUR'));
    f.pick('2027-01-06');
    expect(f.times()).toEqual(['day taken (off)']);
    expect(f.time()).toBeUndefined();
  });

  test('without a day or a time in the form (nothing is free, or it is not known) the lowest price stays', () => {
    const f = form({ lists: LISTS, booking: true, timeless: true });
    expect(f.part('.fprice').textContent).toBe(`from ${money(16_335, 'EUR')}`);
    f.set('currency', 'CZK');
    expect(f.part('.fprice').textContent).toBe(`from ${money(387_200, 'CZK')}`);
  });
});
