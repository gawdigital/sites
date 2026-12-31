import { describe, expect, test } from 'bun:test';

import { catalogueOf } from './catalogue.ts';
import type { PricedTechnician } from './catalogue.ts';
import { EXAMPLE_CATALOGUE, EXAMPLE_TECHNICIANS } from './example.ts';
import { offerOf } from './offers.ts';
import { quote } from './quote.ts';
import { STUDIO_RULES } from './rules.ts';

const DANA: PricedTechnician = { id: 'dana', name: 'Dana', weeklyCapacity: 3000, prices: { mix: { EUR: 15_000 }, mastering: { CZK: 250_000 } } };

describe('what an order page offers', () => {
  test('is the example’s engineers with their prices, the prepared mix as its own price', () => {
    expect(offerOf(EXAMPLE_CATALOGUE, 'mix', 'EUR')).toEqual({
      currency: 'EUR',
      engineers: [
        { id: 'libor', name: 'Libor', price: 20_000, prepared: 40_000 },
        { id: 'nero', name: 'Nèro', price: 30_000, prepared: 50_000 },
      ],
      from: 20_000,
    });
    expect(offerOf(EXAMPLE_CATALOGUE, 'mastering', 'EUR')).toEqual({
      currency: 'EUR',
      engineers: [
        { id: 'libor', name: 'Libor', price: 10_000 },
        { id: 'risto', name: 'Risto', price: 18_000 },
      ],
      from: 10_000,
    });
  });

  test('follows the technicians: one more is offered, one less is not, and the lowest price with them', () => {
    const [libor, nero, risto] = EXAMPLE_TECHNICIANS as [PricedTechnician, PricedTechnician, PricedTechnician];
    const more = offerOf(catalogueOf(STUDIO_RULES, [libor, nero, risto, DANA]), 'mix', 'EUR');
    expect(more.engineers.at(-1)).toEqual({ id: 'dana', name: 'Dana', price: 15_000 });
    expect(more.from).toBe(15_000);
    const less = offerOf(catalogueOf(STUDIO_RULES, [nero, risto]), 'mix', 'EUR');
    expect(less).toEqual({ currency: 'EUR', engineers: [{ id: 'nero', name: 'Nèro', price: 30_000, prepared: 50_000 }], from: 30_000 });
  });

  test('has no price when nobody offers the service, or nobody in that currency', () => {
    expect(offerOf(catalogueOf(STUDIO_RULES, []), 'mix', 'EUR')).toEqual({ currency: 'EUR', engineers: [] });
    expect(offerOf(catalogueOf(STUDIO_RULES, [DANA]), 'mastering', 'EUR')).toEqual({ currency: 'EUR', engineers: [] });
    expect(offerOf(catalogueOf(STUDIO_RULES, [DANA]), 'mastering', 'CZK').from).toBe(250_000);
    expect(offerOf({ ...EXAMPLE_CATALOGUE, services: [] }, 'mix', 'EUR')).toEqual({ currency: 'EUR', engineers: [] });
  });

  test('names the prices the server charges, for every engineer', () => {
    for (const name of ['mix', 'mastering'] as const) {
      for (const engineer of offerOf(EXAMPLE_CATALOGUE, name, 'EUR').engineers) {
        const charged = (service: string) => {
          const priced = quote(EXAMPLE_CATALOGUE, { currency: 'EUR', tracks: [{ service, technician: engineer.id, tracks: 1 }] });
          return priced.ok ? priced.quote.subtotal : undefined;
        };
        expect(charged(name)).toBe(engineer.price);
        if (name === 'mix') expect(charged('mix-preprocess')).toBe(engineer.prepared!);
      }
    }
  });
});
