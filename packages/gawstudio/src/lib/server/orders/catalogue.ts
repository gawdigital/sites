// The studio's catalogue: services, technicians, prices, add-ons, discounts, the VAT rate and the queue weights as
// data of one shape, passed into `quote` and the queue. Nothing here is logic but putting it together: the
// technicians, every price and the discounts are rows of the database (`../db`), everything else is still code
// (`rules.ts`), and `catalogueOf` makes one catalogue of the two. `example.ts` has a catalogue without a database.
import type { TechnicianId, TechnicianRef } from '../shared/technician.ts';
import type { Discount } from './discounts.ts';
import type { Currency, Prices } from './money.ts';

/** The four kinds of work the technicians' queue holds. AI-assisted work is curated, so it queues too. */
export const QUEUE_KINDS = ['mix', 'mastering', 'ai-mix', 'ai-mastering'] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

/**
 * Load is counted in integer units, `LOAD_UNIT` (1000) being one plain mix track, so that kinds add up in one
 * queue and half a track (500) needs no float. A technician doing "6 mixes or 15 masters" a week has a capacity
 * of 6000, with a mix weighing 1000 and a master 400.
 */
export const LOAD_UNIT = 1000;

/** The customer's choice when they name no technician. */
export const ANYONE = 'anyone';

/**
 * A technician as the catalogue lists one. The id is the shared one (`../shared/technician.ts`): the booking's
 * technician with the same id is the same person, and `technicianProblems` checks that the two lists agree.
 */
export interface Technician extends TechnicianRef {
  name: string;
  /** What the technician gets through in a week, in load units. */
  weeklyCapacity: number;
}

/** A per-track service. A technician offers it by having a price for it. */
export interface TrackService {
  id: string;
  name: string;
  kind: QueueKind;
  /** The weight of one track in the queue, in load units. */
  load: number;
  /** Price per track by technician id; the price may differ per technician. */
  prices: Record<TechnicianId, Prices>;
  /** The currencies in which a technician's price was set with VAT, by technician id; the others follow `pricesIncludeVat`. */
  withVat?: Record<TechnicianId, readonly Currency[]>;
  /** Price per track when the customer chooses "anyone"; without it, the lowest technician price applies. */
  anyonePrices?: Prices;
}

/** A per-track extra (post-production, editing, tuning, stems, express …). */
export interface AddOn {
  id: string;
  name: string;
  /** The kinds of service it can be added to. */
  kinds: readonly QueueKind[];
  /** Price per track. */
  prices: Prices;
  /** Load it adds per track, in load units (post-production: 500, half a track); 0 for none. */
  load: number;
}

/**
 * Recording in the studio: sold as a fixed block, a whole day, or by the hour for a free window. The hours here
 * are what is sold; when the blocks are is the booking's (`BookingSettings`), and the booking's
 * `recordingProblems` checks that the two agree.
 */
export interface RecordingPrices {
  block: { hours: number; prices: Prices };
  day: { hours: number; prices: Prices };
  /** Price of one hour of a free window. */
  hour: Prices;
  /** The studio for the same block and day without our technician: the prices alone, the hours are those above. */
  rental?: { block: Prices; day: Prices };
  /** A free window is a positive multiple of this many minutes. */
  windowStepMinutes: number;
  /** The currencies in which a price was set with VAT; the others follow `pricesIncludeVat`. */
  withVat?: Partial<Record<RecordingKind, readonly Currency[]>>;
}

/**
 * What the studio's time is sold by, each with a price of its own: a recording with our technician, and the studio
 * rented without one (`rental-`). Both take the one room.
 */
export const RECORDING_KINDS = ['block', 'day', 'hour', 'rental-block', 'rental-day'] as const;
export type RecordingKind = (typeof RECORDING_KINDS)[number];

/** The recording prices as they are set; a kind without one in a currency is not sold in it. */
export interface RecordingAsked {
  prices: Readonly<Partial<Record<RecordingKind, Prices>>>;
  withVat?: RecordingPrices['withVat'];
}

export interface Catalogue {
  /** The VAT rate on everything the studio sells, in basis points. */
  vatRateBp: number;
  /**
   * Per currency, whether the catalogue's prices in it include VAT, unless a price says so itself (`withVat`).
   * `false`: prices are net and VAT is added on top; `true`: prices are what the customer pays and the VAT is taken
   * out of them.
   */
  pricesIncludeVat: Record<Currency, boolean>;
  technicians: readonly Technician[];
  recording?: RecordingPrices;
  services: readonly TrackService[];
  addOns: readonly AddOn[];
  /** Every discount, whoever can have it: `quote` applies those open to its buyer. */
  discounts: readonly Discount[];
}

/** A service without its prices, which belong to the technicians. */
export type ServiceDefinition = Omit<TrackService, 'prices'>;

/** What the studio sells and how it counts, whoever does the work: the catalogue less its technicians, the prices and the discounts. */
export interface StudioRules extends Omit<Catalogue, 'technicians' | 'services' | 'discounts' | 'recording'> {
  /** The hours recording is sold by. */
  recording?: { block: { hours: number }; day: { hours: number }; windowStepMinutes: number };
  services: readonly ServiceDefinition[];
}

/** A technician with what they ask: prices per track by service id. No entry for a service: they do not offer it. */
export interface PricedTechnician extends Technician {
  prices: Readonly<Record<string, Prices>>;
  /** The currencies in which a service's price was set with VAT, by service id; absent when none was. */
  withVat?: Readonly<Record<string, readonly Currency[]>>;
}

/**
 * The catalogue of these technicians under these rules, in the order given. Whoever is left out is in no price, so
 * neither "anyone" nor a lowest price can come from them.
 */
export function catalogueOf(rules: StudioRules, technicians: readonly PricedTechnician[], discounts: readonly Discount[] = [], asked: RecordingAsked = { prices: {} }): Catalogue {
  const { recording, ...rest } = rules;
  const { prices: sold, withVat: soldWithVat } = asked;
  return {
    ...rest,
    ...(recording
      ? {
          recording: {
            block: { ...recording.block, prices: sold.block ?? {} },
            day: { ...recording.day, prices: sold.day ?? {} },
            hour: sold.hour ?? {},
            rental: { block: sold['rental-block'] ?? {}, day: sold['rental-day'] ?? {} },
            windowStepMinutes: recording.windowStepMinutes,
            ...(soldWithVat ? { withVat: soldWithVat } : {}),
          },
        }
      : {}),
    discounts,
    technicians: technicians.map(({ id, name, weeklyCapacity }) => ({ id, name, weeklyCapacity })),
    services: rules.services.map((service) => {
      const withVat = technicians.flatMap(({ id, withVat = {} }) => (Object.hasOwn(withVat, service.id) ? [[id, withVat[service.id]!] as const] : []));
      return {
        ...service,
        prices: Object.fromEntries(technicians.flatMap(({ id, prices }) => (Object.hasOwn(prices, service.id) ? [[id, prices[service.id]!]] : []))),
        ...(withVat.length > 0 ? { withVat: Object.fromEntries(withVat) } : {}),
      };
    }),
  };
}

/** The technicians who offer a service in a currency, in catalogue order: the candidates for "anyone". */
export function techniciansFor(catalogue: Catalogue, serviceId: string, currency: Currency): Technician[] {
  const service = catalogue.services.find((s) => s.id === serviceId);
  if (!service) return [];
  return catalogue.technicians.filter((t) => Object.hasOwn(service.prices, t.id) && service.prices[t.id]![currency] !== undefined);
}
