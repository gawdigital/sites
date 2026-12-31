import { describe, expect, test } from 'bun:test';

import { EXAMPLE_CATALOGUE } from '../orders/index.ts';
import { CatalogueRepository, RecordingRepository } from './index.ts';
import type { RecordingEntry } from './recording.ts';
import { memoryD1 } from './testing.ts';

const onD1 = () => {
  const db = memoryD1();
  const clock = { now: 1_000 };
  return { db, clock, recording: new RecordingRepository(db, () => clock.now), history: () => db.sqlite.query('SELECT kind, currency, amount, includes_vat, at FROM recording_price_history WHERE at > 0 ORDER BY rowid').all() };
};
const STORED: RecordingEntry[] = [{ kind: 'block', currency: 'CZK', amount: 320_000 }, { kind: 'day', currency: 'CZK', amount: 640_000 }, { kind: 'hour', currency: 'CZK', amount: 80_000 }];
const DEPOSIT = { CZK: 1_000_000, EUR: 40_000 };

describe('the recording prices', () => {
  test('start as they were in the code, and the catalogue has them', async () => {
    const { db, recording } = onD1();
    expect(await recording.read()).toEqual({ prices: { block: { CZK: 320_000 }, day: { CZK: 640_000 }, hour: { CZK: 80_000 } }, deposit: DEPOSIT, revision: 0 });
    expect((await new CatalogueRepository(db).read()).recording).toEqual(EXAMPLE_CATALOGUE.recording!);
  });

  test('are replaced as a whole, each with VAT or without it, and only what changed goes to the history', async () => {
    const { recording, history } = onD1();
    const [block, day] = STORED as [RecordingEntry, RecordingEntry];
    expect(await recording.update(0, [block, { ...day, withVat: true }, { kind: 'block', currency: 'EUR', amount: 15_000, withVat: true }])).toEqual({ ok: true });
    expect(await recording.read()).toEqual({ prices: { block: { CZK: 320_000, EUR: 15_000 }, day: { CZK: 640_000 } }, withVat: { block: ['EUR'], day: ['CZK'] }, deposit: DEPOSIT, revision: 1 });
    expect(history()).toEqual([
      { kind: 'day', currency: 'CZK', amount: 640_000, includes_vat: 1, at: 1_000 },
      { kind: 'block', currency: 'EUR', amount: 15_000, includes_vat: 1, at: 1_000 },
      { kind: 'hour', currency: 'CZK', amount: null, includes_vat: 0, at: 1_000 },
    ]);
  });

  test('from an older copy are a conflict that writes nothing, the history neither', async () => {
    const { recording, history } = onD1();
    await recording.update(0, STORED);
    expect(await recording.update(0, [{ kind: 'day', currency: 'EUR', amount: 1 }])).toEqual({ ok: false, reason: 'conflict' });
    expect(await recording.read()).toMatchObject({ prices: { day: { CZK: 640_000 } }, revision: 1 });
    expect(history()).toEqual([]);
  });

  test('that are no prices are named, and nothing is written', async () => {
    const { recording } = onD1();
    for (const amount of [0, -1, 1.5, Number.NaN, 1e12]) expect(await recording.update(0, [...STORED.slice(1), { kind: 'block', currency: 'EUR', amount }])).toEqual({ ok: false, reason: 'invalid', problems: [{ kind: 'block', currency: 'EUR' }] });
    expect((await recording.read()).revision).toBe(0);
  });

  test('may all be empty: then no session can be ordered, and the rest of the catalogue stands', async () => {
    const { db, recording } = onD1();
    expect(await recording.update(0, [])).toEqual({ ok: true });
    const catalogue = await new CatalogueRepository(db).read();
    expect(catalogue.recording).toMatchObject({ block: { hours: 4, prices: {} }, hour: {} });
    expect(catalogue.technicians.length).toBeGreaterThan(0);
  });
});

describe('the deposit of the rental', () => {
  test('is replaced with the prices and under their revision, and left alone by a write that names none', async () => {
    const { recording } = onD1();
    expect(await recording.deposit()).toEqual(DEPOSIT);
    expect(await recording.update(0, STORED, [{ currency: 'CZK', amount: 500_000 }])).toEqual({ ok: true });
    expect(await recording.update(0, STORED, [])).toEqual({ ok: false, reason: 'conflict' });
    expect(await recording.update(1, STORED)).toEqual({ ok: true });
    expect(await recording.deposit()).toEqual({ CZK: 500_000 });
    expect(await recording.update(2, STORED, [])).toEqual({ ok: true });
    expect(await recording.read()).toMatchObject({ deposit: {}, revision: 3 });
  });

  test('that is none is named, and nothing is written', async () => {
    const { recording } = onD1();
    expect(await recording.update(0, [], [{ currency: 'EUR', amount: Number.NaN }])).toEqual({ ok: false, reason: 'invalid', problems: [{ kind: 'deposit', currency: 'EUR' }] });
    expect(await recording.read()).toMatchObject({ prices: { hour: { CZK: 80_000 } }, deposit: DEPOSIT, revision: 0 });
  });
});
