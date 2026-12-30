// What runs by itself, once an hour, in production only (previews have no schedule): the tours that are over.
import { bindings } from '@gaw/contact/endpoint.ts';

import { LAUNCHED, ORIGIN } from '../studio.ts';
import { database, mailSecrets } from './platform.ts';
import { afterTours, tourContext } from './tours.ts';

export async function scheduled(): Promise<void> {
  // Until the launch the database is the previews' too: its tours are tests.
  if (LAUNCHED) await afterTours(await tourContext(await database(), ORIGIN, await mailSecrets(), await bindings(), Date.now()));
}
