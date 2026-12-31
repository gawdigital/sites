import { expect, test } from 'bun:test';

const read = async (file: string) => Bun.JSONC.parse(await Bun.file(new URL(`../../../${file}`, import.meta.url)).text()) as Record<string, any>;

test("the adapter's configuration is the Worker's own but for `main`, and only production has the schedule", async () => {
  const [ours, adapters] = [await read('wrangler.jsonc'), await read('wrangler.adapter.jsonc')];
  for (const key of ['name', 'compatibility_date', 'compatibility_flags', 'assets']) expect(adapters[key]).toEqual(ours[key]);
  expect(ours.main).toBe('worker.js');
  expect(adapters.main).toBe(`${ours.assets.directory}/_worker.js`);
  expect(ours.triggers.crons).toHaveLength(1);
  expect(ours.previews.triggers).toBeUndefined();
});
