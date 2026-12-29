import { describe, expect, test } from 'bun:test';

import { memoryD1 } from '../db/testing.ts';
import { CatalogueRepository, detailProblems } from '../db/index.ts';
import { detailsOf, errorsOf, PRICE_FIELDS, textOf, unitsOf, valuesFrom, valuesOf } from './form.ts';

describe('typed numbers', () => {
  test.each([
    ['200', 20_000],
    ['199.5', 19_950],
    ['199,50', 19_950],
    ['0.01', 1],
    [' 1 200,50 ', 120_050],
    ['1\u00a0200', 120_000],
    // The one a float gets wrong: 1.1 * 100 is 110.00000000000001, 4.35 * 100 is 434.99999999999994.
    ['1.1', 110],
    ['4.35', 435],
    ['007', 700],
  ])('%p is %p of the smallest unit', (text, units) => {
    expect(unitsOf(text, 7, 2)).toBe(units);
  });

  test.each(['', 'abc', '-1', '+1', '1e3', '0x10', '1.234', '1,200.50', '1.', '.5', '12345678', 'Infinity', '١'])('%p is no number of at most two decimals', (text) => {
    expect(unitsOf(text, 7, 2)).toBeNaN();
  });

  test('are shown as they would be typed', () => {
    expect([textOf(20_000, 2), textOf(19_950, 2), textOf(5, 2), textOf(6000, 3), textOf(6500, 3), textOf(400, 3), textOf(0, 3)]).toEqual(['200', '199.50', '0.05', '6', '6.5', '0.4', '0']);
    for (const units of [0, 1, 10, 99, 100, 12_345, 999_999]) for (const decimals of [2, 3]) expect(unitsOf(textOf(units, decimals), 7, decimals)).toBe(units);
  });
});

describe('the form', () => {
  test('shows a stored technician and reads back the same one', async () => {
    const catalogue = new CatalogueRepository(memoryD1());
    for (const technician of await catalogue.technicians()) {
      const details = detailsOf(valuesFrom(technician));
      expect(details).toMatchObject({ name: technician.name, weeklyCapacity: technician.weeklyCapacity, position: technician.position });
      expect(await catalogue.update(technician.id, 0, details)).toEqual({ ok: true });
    }
    expect((await catalogue.technicians()).map(({ revision, ...rest }) => ({ ...rest, revision: revision - 1 }))).toEqual(await new CatalogueRepository(memoryD1()).technicians());
  });

  test('has a price for every service in both currencies, and an empty one is not asked', () => {
    expect(PRICE_FIELDS).toHaveLength(10);
    expect(detailsOf({ name: 'Dana', capacity: '1', position: '1', 'price:mix:EUR': ' ', 'price:mastering:CZK': '2500' }).prices).toEqual([{ service: 'mastering', currency: 'CZK', amount: 250_000 }]);
  });

  test('takes its own fields only', () => {
    const form = new FormData();
    form.set('name', 'Dana');
    form.set('price:vocals:EUR', '1');
    form.set('capacity', new File(['6'], 'six.txt'));
    const values = valuesOf(form);
    expect(values.name).toBe('Dana');
    expect(values.capacity).toBe('');
    expect(Object.keys(values)).not.toContain('price:vocals:EUR');
  });

  test('has each problem at its field', () => {
    const details = detailsOf({ name: ' ', capacity: 'six', position: '1.5', 'price:mix:EUR': '0', 'price:mastering:EUR': 'free', 'price:mix-preprocess:CZK': '100' });
    expect(errorsOf(detailProblems(details))).toEqual({
      name: 'name_empty',
      capacity: 'capacity',
      position: 'position',
      'price:mix:EUR': 'price',
      'price:mastering:EUR': 'price',
      'price:mix-preprocess:CZK': 'needs_mix',
    });
  });
});
