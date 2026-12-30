// A catalogue without a database: the tests' fixture, and nothing the site shows or charges. Its technicians,
// discounts and recording prices are the ones the database starts with (migrations 0003 to 0005; `../db/catalogue.test.ts` holds the two to
// each other). From then on the admin changes them, and this does not follow.
import { catalogueOf, LOAD_UNIT } from './catalogue.ts';
import type { Catalogue, PricedTechnician, RecordingAsked } from './catalogue.ts';
import type { Discount } from './discounts.ts';
import { STUDIO_RULES } from './rules.ts';

/**
 * The starting points of issue #29: the old store's EUR prices, and "6 mixes or 15 masters" a week for everyone. The
 * prices of the two AI-assisted services, and who curates them, are placeholders.
 */
export const EXAMPLE_TECHNICIANS: readonly PricedTechnician[] = [
  {
    id: 'libor',
    name: 'Libor',
    weeklyCapacity: 6 * LOAD_UNIT,
    prices: {
      mix: { EUR: 20_000 },
      'mix-preprocess': { EUR: 40_000 },
      mastering: { EUR: 10_000 },
      'ai-mix': { EUR: 5_000 },
      'ai-mastering': { EUR: 2_500 },
    },
  },
  { id: 'nero', name: 'Nèro', weeklyCapacity: 6 * LOAD_UNIT, prices: { mix: { EUR: 30_000 }, 'mix-preprocess': { EUR: 50_000 } } },
  { id: 'risto', name: 'Risto', weeklyCapacity: 6 * LOAD_UNIT, prices: { mastering: { EUR: 18_000 } } },
];

/** 1 January 2026 in Prague. */
const START_OF_2026 = Date.UTC(2025, 11, 31, 23);

/** Issue #29's 5 % from five tracks, and the offer on the sale card. */
export const EXAMPLE_DISCOUNTS: readonly Discount[] = [
  {
    id: 'quantity-5',
    names: { en: 'Quantity discount', de: 'Mengenrabatt', cs: 'Množstevní sleva' },
    value: { kind: 'tiers', tiers: [{ minTracks: 5, rateBp: 500 }] },
    application: 'automatic',
    audience: 'everyone',
    validFrom: START_OF_2026,
    services: ['mix', 'mastering'],
    requires: [],
    firstOrder: false,
    stackable: true,
    active: true,
  },
  {
    id: 'first-order',
    names: { en: 'First order discount', de: 'Rabatt auf die erste Bestellung', cs: 'Sleva na první objednávku' },
    value: { kind: 'percent', rateBp: 1000 },
    application: 'offer',
    audience: 'everyone',
    validFrom: START_OF_2026,
    services: ['mix', 'mastering', 'ai-mix', 'ai-mastering', 'recording'],
    requires: [],
    firstOrder: true,
    customerLimit: 1,
    stackable: false,
    active: true,
  },
];

/** 800 Kč an hour net, so a 4 h block is 3,200 Kč and a day 6,400 Kč. */
export const EXAMPLE_RECORDING: RecordingAsked = { prices: { block: { CZK: 320_000 }, day: { CZK: 640_000 }, hour: { CZK: 80_000 } } };

export const EXAMPLE_CATALOGUE: Catalogue = catalogueOf(STUDIO_RULES, EXAMPLE_TECHNICIANS, EXAMPLE_DISCOUNTS, EXAMPLE_RECORDING);
