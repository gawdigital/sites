import { describe, expect, test } from 'bun:test';

import { BLOCKABLE, BlockingRepository, MAX_BLOCKING } from './blocking.ts';
import type { BlockingCalendar } from './blocking.ts';
import { memoryD1 } from './testing.ts';

const onD1 = () => new BlockingRepository(memoryD1());
const HOLIDAYS: BlockingCalendar = { id: 'a', name: 'Holidays', services: [...BLOCKABLE] };

describe('the calendars that block single services', () => {
  test('are none at first', async () => {
    expect(await onD1().read()).toEqual({ calendars: [], revision: 0 });
  });

  test('keep every service on its own, and one that blocks nothing is dropped', async () => {
    const blocking = onD1();
    const each = BLOCKABLE.map((service): BlockingCalendar => ({ id: service, name: `x ${service}`, services: [service] }));
    expect(await blocking.update(0, each)).toEqual({ ok: true });
    expect(await blocking.calendars()).toEqual(each.toSorted((a, b) => (a.name < b.name ? -1 : 1)));
    expect(await blocking.update(1, [HOLIDAYS, { ...HOLIDAYS, id: 'b', services: [] }])).toEqual({ ok: true });
    expect(await blocking.read()).toEqual({ calendars: [HOLIDAYS], revision: 2 });
  });

  test('from an older copy, or too many, write nothing', async () => {
    const blocking = onD1();
    await blocking.update(0, [HOLIDAYS]);
    expect(await blocking.update(0, [])).toEqual({ ok: false, reason: 'conflict' });
    expect(await blocking.update(1, Array.from({ length: MAX_BLOCKING + 1 }, (_, i) => ({ ...HOLIDAYS, id: `${i}` })))).toEqual({ ok: false, reason: 'many' });
    expect(await blocking.read()).toEqual({ calendars: [HOLIDAYS], revision: 1 });
  });
});
