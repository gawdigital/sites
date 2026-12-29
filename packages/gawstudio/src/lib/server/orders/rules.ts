// What of the catalogue is still code (issue #29 makes it admin items too): the services with their weights in the
// queue, the VAT rate, the quantity discount, the add-ons and the recording prices. The technicians, their capacity
// and their prices are not here: they are rows of the database, edited in the admin (`../db/catalogue.ts`).
import type { StudioRules } from './catalogue.ts';

/**
 * The starting points of issue #29. Recording is 800 Kč an hour net (a 4 h block 3,200 Kč, a day 6,400 Kč); prices in
 * both currencies are taken as net until the owner says otherwise. No add-on has a price yet, so none is listed. The
 * weights are the specification's "6 mixes or 15 masters"; those of mix with preprocess and of the AI kinds are
 * guesses, and the two AI-assisted services are placeholders. A service's id is in the technicians' prices and in the
 * orders: rename the service, not the id.
 */
export const STUDIO_RULES: StudioRules = {
  vatRateBp: 2100,
  pricesIncludeVat: { CZK: false, EUR: false },
  recording: {
    block: { hours: 4, prices: { CZK: 320_000 } },
    day: { hours: 8, prices: { CZK: 640_000 } },
    hour: { CZK: 80_000 },
    windowStepMinutes: 60,
  },
  services: [
    { id: 'mix', name: 'Mix', kind: 'mix', load: 1000 },
    { id: 'mix-preprocess', name: 'Mix with Preprocess', kind: 'mix', load: 1500 },
    { id: 'mastering', name: 'Mastering', kind: 'mastering', load: 400 },
    // AI-assisted work is curated by a technician, so it is priced per technician like the rest and queues too.
    { id: 'ai-mix', name: 'AI Mix', kind: 'ai-mix', load: 300 },
    { id: 'ai-mastering', name: 'AI Mastering', kind: 'ai-mastering', load: 100 },
  ],
  addOns: [],
  discounts: [
    {
      id: 'quantity-5',
      name: 'Quantity discount',
      kinds: ['mix', 'mastering'],
      minTracks: 5,
      rateBp: 500,
      includesAddOns: false,
    },
  ],
};
