import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CatalogueRepository, RecordingRepository } from './index.ts';
import { memoryD1 } from './testing.ts';

/** What the studio costs without our technician. */
const RENTAL = { 'rental-block': { CZK: 220_000, EUR: 7_500 }, 'rental-day': { CZK: 440_000, EUR: 15_000 } };
const PRICES = readFileSync(join(import.meta.dir, 'prices.sql'), 'utf8');

const onD1 = () => {
  const db = memoryD1();
  const rows = (table: string) => db.sqlite.query(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
  return {
    catalogue: new CatalogueRepository(db),
    recording: new RecordingRepository(db, () => 1_000),
    run: () => void db.sqlite.run(PRICES),
    all: () => ['technician_prices', 'price_history', 'recording_prices', 'recording_price_history'].map(rows),
    history: () => db.sqlite.query("SELECT service, amount, at FROM price_history WHERE technician_id = 'libor' AND service = 'mix' ORDER BY currency, at").all(),
  };
};

describe('the prices a new database gets after the migrations', () => {
  test('fill both lists', async () => {
    const { catalogue, recording, run, all, history } = onD1();
    run();
    expect((await catalogue.technicians()).map(({ id, prices }) => ({ id, prices }))).toEqual([
      {
        id: 'libor',
        prices: {
          mix: { EUR: 25_000, CZK: 600_000 },
          'mix-preprocess': { EUR: 40_000, CZK: 960_000 },
          mastering: { EUR: 10_000, CZK: 240_000 },
          'ai-mix': { EUR: 5_000 },
          'ai-mastering': { EUR: 2_500 },
        },
      },
      { id: 'nero', prices: { mix: { EUR: 30_000, CZK: 720_000 }, 'mix-preprocess': { EUR: 50_000, CZK: 1_200_000 } } },
      { id: 'risto', prices: { mastering: { EUR: 18_000, CZK: 430_000 } } },
    ]);
    expect((await recording.read()).withVat).toEqual({ 'rental-block': ['CZK'], 'rental-day': ['CZK'] });
    expect((await recording.read()).prices).toEqual({ block: { CZK: 320_000, EUR: 13_500 }, day: { CZK: 640_000, EUR: 27_000 }, hour: { CZK: 80_000, EUR: 3_500 }, ...RENTAL });
    expect(history()).toEqual([{ service: 'mix', amount: 600_000, at: 0 }, { service: 'mix', amount: 25_000, at: 0 }]);
    const [prices, past, sessions, pastSessions] = all();
    expect([past?.length, pastSessions?.length]).toEqual([prices?.length, sessions?.length]);
  });

  test('are the same after a second run', () => {
    const { run, all } = onD1();
    run();
    const once = all();
    run();
    expect(all()).toEqual(once);
  });

  test('leave alone what the admin has set or removed', async () => {
    const { catalogue, recording, run, all } = onD1();
    const libor = (await catalogue.technicians())[0]!;
    const save = async (revision: number, prices: { service: string; currency: 'CZK' | 'EUR'; amount: number }[]) =>
      expect(await catalogue.update('libor', revision, { name: libor.name, weeklyCapacity: libor.weeklyCapacity, position: libor.position, prices })).toEqual({ ok: true });
    // Mix ends at the old 200 EUR on purpose, and mastering in crowns was set and removed again.
    await save(0, [{ service: 'mix', currency: 'EUR', amount: 21_000 }, { service: 'mix', currency: 'CZK', amount: 555_500 }, { service: 'mastering', currency: 'CZK', amount: 1_000 }]);
    await save(1, [{ service: 'mix', currency: 'EUR', amount: 20_000 }, { service: 'mix', currency: 'CZK', amount: 555_500 }]);
    expect(await recording.update(0, [{ kind: 'hour', currency: 'EUR', amount: 9_900 }])).toEqual({ ok: true });
    const past = all()[1]!.length;
    run();
    const after = (await catalogue.technicians())[0]!;
    expect(after.prices).toEqual({ mix: { EUR: 20_000, CZK: 555_500 } });
    expect((await recording.read()).prices).toEqual({ hour: { EUR: 9_900 }, block: { EUR: 13_500 }, day: { EUR: 27_000 }, ...RENTAL });
    // Nèro's two and Risto's one.
    expect(all()[1]!.length).toBe(past + 3);
  });

  test('add no prepared mix where the admin removed the mix, so that the form can still be saved', async () => {
    const { catalogue, run } = onD1();
    const { name, weeklyCapacity, position } = (await catalogue.technicians())[0]!;
    const kept = { service: 'mastering', currency: 'EUR', amount: 10_000 } as const;
    await catalogue.update('libor', 0, { name, weeklyCapacity, position, prices: [kept, { service: 'mix', currency: 'CZK', amount: 1_000_000 }] });
    await catalogue.update('libor', 1, { name, weeklyCapacity, position, prices: [kept] });
    run();
    expect((await catalogue.technicians())[0]!.prices).toEqual({ mastering: { EUR: 10_000, CZK: 240_000 } });
  });

  test('turn away a form of the admin opened before them', async () => {
    const { catalogue, recording, run } = onD1();
    const { name, weeklyCapacity, position } = (await catalogue.technicians())[0]!;
    run();
    expect(await catalogue.update('libor', 0, { name, weeklyCapacity, position, prices: [] })).toEqual({ ok: false, reason: 'conflict' });
    expect(await recording.update(0, [])).toEqual({ ok: false, reason: 'conflict' });
  });
});
