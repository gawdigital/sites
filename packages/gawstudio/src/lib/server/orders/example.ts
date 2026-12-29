// A catalogue without a database: the tests' fixture, and nothing the site shows or charges. Its technicians are the
// ones the database starts with (migration 0003; `../db/catalogue.test.ts` holds the two to each other). From then
// on the admin changes them, and this does not follow.
import { catalogueOf, LOAD_UNIT } from './catalogue.ts';
import type { Catalogue, PricedTechnician } from './catalogue.ts';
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

export const EXAMPLE_CATALOGUE: Catalogue = catalogueOf(STUDIO_RULES, EXAMPLE_TECHNICIANS);
