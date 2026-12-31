// Pricing an order from the catalogue. Pure: a catalogue and a request in, a priced order (or the reasons it
// cannot be priced) out.
//
// How the sums are made:
// - Every amount is an integer in the minor unit of the quote's one currency. A quote never mixes currencies; an
//   item with no price in the requested currency is an error, not a conversion.
// - A price is net or gross as it was set (`askedPrice`). Lines are net when every price of the order is, and gross as
//   soon as one price was set with VAT or a fixed amount comes off: the net ones among them get their VAT added
//   (`grossOfNet`). So a round price with VAT stays exactly that on the page, in the payment and on the invoice.
// - A discount is a line of its own, negative, rounded half away from zero to the minor unit (`percentOf`). Which
//   apply, in which order and from what is `discounts.ts`.
// - VAT is computed once per quote on the sum of the lines, not per line, so the totals never drift by rounding.
//   Net prices: `vat = round(subtotal × rate)`, `total = subtotal + vat`. Gross prices: `total` is the sum,
//   `subtotal = round(total / (1 + rate))`, `vat = total − subtotal`. Both round half away from zero.
// - Every line's amount is `lineAmount(quantity, unitPrice)` and the totals are `totals` of their sum, both from
//   `../shared/money.ts`. The invoicing computes a document's total with the same two functions from the same
//   quantities and unit prices, so an invoice made from a quote's lines has the quote's total by construction.
import { ANYONE } from './catalogue.ts';
import type { AddOn, Catalogue, QueueKind, RecordingKind, TrackService } from './catalogue.ts';
import { combinationsOf, isOpenTo, reductionsOf } from './discounts.ts';
import type { Buyer, DiscountedService, Reduction } from './discounts.ts';
import { formatRate, grossOfNet, lineAmount, netOfGross, totals } from './money.ts';
import type { Currency, Prices } from './money.ts';
import { STUDIO_RULES } from './rules.ts';

/** A recording session: a fixed block, a whole day, or a free window paid by the hour. The first two also without our technician. */
export type SessionRequest = ({ type: Exclude<RecordingKind, 'hour'> } | { type: 'window'; minutes: number }) & {
  /** The session's Prague date, for the line's text only; booking the slot is not this module's. */
  date?: string;
};

export interface AddOnRequest {
  id: string;
  /** On how many of the line's tracks; all of them when left out. */
  tracks?: number;
}

export interface TrackRequest {
  service: string;
  /** A technician id, or `ANYONE`. */
  technician: string;
  tracks: number;
  addOns?: readonly AddOnRequest[];
}

/** The order form's optional company details, carried to the invoice untouched. */
export interface CompanyDetails {
  name?: string;
  companyId?: string;
  vatId?: string;
}

export interface QuoteRequest {
  currency: Currency;
  recording?: readonly SessionRequest[];
  tracks?: readonly TrackRequest[];
  company?: CompanyDetails;
}

/** One invoice-ready line. `description` is English; `type`, `code` and `technician` let a page word it itself. */
export interface QuoteLine {
  type: 'recording' | 'service' | 'addon' | 'discount';
  /** The catalogue item: a `RecordingKind` for recording, else the service, add-on or discount id. */
  code: string;
  description: string;
  technician?: string;
  /** Sessions, hours (a window may be a fraction of an hour), tracks; 1 for a discount. */
  quantity: number;
  unit: 'session' | 'hour' | 'track' | 'discount';
  /** In the quote's price basis, minor units. */
  unitPrice: number;
  /** In the quote's price basis, minor units; negative for a discount. */
  amount: number;
  vatRateBp: number;
}

/** What an order line puts into a technician's queue. */
export interface WorkItem {
  service: string;
  kind: QueueKind;
  /** A technician id, or `ANYONE`. */
  technician: string;
  tracks: number;
  /** Tracks × the service's weight, plus the add-ons' load, in load units. */
  load: number;
}

export interface Quote {
  currency: Currency;
  /** The basis of the lines' amounts. */
  pricesIncludeVat: boolean;
  vatRateBp: number;
  lines: QuoteLine[];
  /** Net of VAT. */
  subtotal: number;
  vat: number;
  /** What the customer pays. */
  total: number;
  work: WorkItem[];
  company?: CompanyDetails;
}

export type QuoteErrorCode =
  | 'empty'
  | 'no-recording'
  | 'invalid-session'
  | 'unknown-service'
  | 'unknown-technician'
  | 'not-offered'
  | 'invalid-tracks'
  | 'unknown-addon'
  | 'addon-not-applicable'
  | 'duplicate-addon'
  | 'invalid-addon-tracks'
  | 'no-price';

export interface QuoteError {
  code: QuoteErrorCode;
  /** Where in the request: `recording[0]`, `tracks[1].addOns[0]`. */
  path: string;
}

export type QuoteResult = { ok: true; quote: Quote } | { ok: false; errors: QuoteError[] };

/** A priced line before the quote's basis is known. */
type Item = QuoteLine & {
  /** Whether its price was set with VAT. */
  withVat: boolean;
  /** What a discount knows it by; an add-on has none, since no discount takes from one. */
  service?: DiscountedService;
  /** The service's name, for the text of its quantity discount. */
  name?: string;
};

type Draft = { lines: Item[]; work: WorkItem[]; errors: QuoteError[]; currency: Currency; vatRateBp: number; withVat: boolean };

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** A catalogue amount is usable only as a non-negative integer. */
const priceIn = (prices: Prices | undefined, currency: Currency): number | undefined => {
  const p = prices?.[currency];
  return p !== undefined && Number.isSafeInteger(p) && p >= 0 ? p : undefined;
};

/** A price as it was set: the amount, and whether it is with VAT. */
export interface AskedPrice {
  amount: number;
  withVat: boolean;
}

/**
 * The per-track price of a service for the customer's choice. "Anyone" pays the catalogue's `anyonePrices`, or
 * else the lowest price any technician asks, compared with VAT: nobody pays more for not choosing.
 */
export function askedPrice(catalogue: Pick<Catalogue, 'pricesIncludeVat' | 'vatRateBp'>, service: TrackService, technician: string, currency: Currency): AskedPrice | undefined {
  const usual = catalogue.pricesIncludeVat[currency];
  const of = (id: string): AskedPrice | undefined => {
    const amount = Object.hasOwn(service.prices, id) ? priceIn(service.prices[id], currency) : undefined;
    const set = service.withVat && Object.hasOwn(service.withVat, id) ? service.withVat[id]! : [];
    return amount === undefined ? undefined : { amount, withVat: usual || set.includes(currency) };
  };
  if (technician !== ANYONE) return of(technician);
  const fixed = priceIn(service.anyonePrices, currency);
  if (fixed !== undefined) return { amount: fixed, withVat: usual };
  const gross = (price: AskedPrice) => (price.withVat ? price.amount : grossOfNet(price.amount, catalogue.vatRateBp));
  return Object.keys(service.prices).flatMap((id) => of(id) ?? []).reduce<AskedPrice | undefined>((low, price) => (low && gross(low) <= gross(price) ? low : price), undefined);
}

/** `askedPrice` without VAT. */
export function trackPrice(service: TrackService, technician: string, currency: Currency, rules: Pick<Catalogue, 'pricesIncludeVat' | 'vatRateBp'> = STUDIO_RULES): number | undefined {
  const asked = askedPrice(rules, service, technician, currency);
  return asked?.withVat ? netOfGross(asked.amount, rules.vatRateBp) : asked?.amount;
}

/** The sessions of a fixed length: how long each is, and whether it is without our technician. */
const SESSIONS: Record<Exclude<RecordingKind, 'hour'>, { length: 'block' | 'day'; rental: boolean }> = {
  block: { length: 'block', rental: false },
  day: { length: 'day', rental: false },
  'rental-block': { length: 'block', rental: true },
  'rental-day': { length: 'day', rental: true },
};

function priceSession(catalogue: Catalogue, session: SessionRequest, path: string, draft: Draft): void {
  const recording = catalogue.recording;
  if (!recording) return void draft.errors.push({ code: 'no-recording', path });
  const on = session.date ? ` (${session.date})` : '';
  const base = { type: 'recording', service: 'recording', vatRateBp: draft.vatRateBp } as const;
  const withVat = (kind: RecordingKind) => draft.withVat || (recording.withVat?.[kind]?.includes(draft.currency) ?? false);

  if (session.type === 'window') {
    const step = recording.windowStepMinutes;
    if (!isCount(session.minutes) || !isCount(step) || session.minutes % step !== 0) {
      return void draft.errors.push({ code: 'invalid-session', path });
    }
    const hour = priceIn(recording.hour, draft.currency);
    if (hour === undefined) return void draft.errors.push({ code: 'no-price', path });
    const hours = session.minutes / 60;
    // A window that is not whole hours is rounded to the minor unit, half away from zero.
    const amount = lineAmount(hours, hour);
    draft.lines.push({ ...base, withVat: withVat('hour'), code: 'hour', description: `Recording, ${hours} h${on}`, quantity: hours, unit: 'hour', unitPrice: hour, amount });
    return;
  }

  const sold = SESSIONS[session.type];
  if (!sold || !Object.hasOwn(SESSIONS, session.type)) return void draft.errors.push({ code: 'invalid-session', path });
  const { hours, prices } = recording[sold.length];
  const price = priceIn(sold.rental ? recording.rental?.[sold.length] : prices, draft.currency);
  if (price === undefined) return void draft.errors.push({ code: 'no-price', path });
  const what = sold.length === 'block' ? `${hours} h block` : `whole day (${hours} h)`;
  draft.lines.push({ ...base, withVat: withVat(session.type), code: session.type, description: `${sold.rental ? 'Studio rental without a technician' : 'Recording'}, ${what}${on}`, quantity: 1, unit: 'session', unitPrice: price, amount: lineAmount(1, price) });
}

/** The add-ons of one track line, validated: their lines and load, or `undefined` once an error was noted. */
function priceAddOns(
  catalogue: Catalogue,
  service: TrackService,
  request: TrackRequest,
  path: string,
  draft: Draft,
): { lines: Item[]; load: number } | undefined {
  const lines: Item[] = [];
  const seen = new Set<string>();
  let load = 0;
  let failed = false;
  (request.addOns ?? []).forEach((wanted, i) => {
    const at = `${path}.addOns[${i}]`;
    const fail = (code: QuoteErrorCode) => {
      draft.errors.push({ code, path: at });
      failed = true;
    };
    const addOn: AddOn | undefined = catalogue.addOns.find((a) => a.id === wanted.id);
    if (!addOn) return fail('unknown-addon');
    if (!addOn.kinds.includes(service.kind)) return fail('addon-not-applicable');
    if (seen.has(addOn.id)) return fail('duplicate-addon');
    seen.add(addOn.id);
    const tracks = wanted.tracks ?? request.tracks;
    if (!isCount(tracks) || tracks > request.tracks) return fail('invalid-addon-tracks');
    const price = priceIn(addOn.prices, draft.currency);
    if (price === undefined) return fail('no-price');
    load += Math.max(0, addOn.load) * tracks;
    lines.push({
      type: 'addon',
      code: addOn.id,
      description: `${addOn.name} (${service.name})`,
      technician: request.technician,
      quantity: tracks,
      unit: 'track',
      unitPrice: price,
      amount: lineAmount(tracks, price),
      vatRateBp: draft.vatRateBp,
      withVat: draft.withVat,
    });
  });
  return failed ? undefined : { lines, load };
}

function priceTracks(catalogue: Catalogue, request: TrackRequest, path: string, draft: Draft): void {
  const service = catalogue.services.find((s) => s.id === request.service);
  if (!service) return void draft.errors.push({ code: 'unknown-service', path });
  if (!isCount(request.tracks)) return void draft.errors.push({ code: 'invalid-tracks', path });

  const technician = catalogue.technicians.find((t) => t.id === request.technician);
  if (request.technician !== ANYONE) {
    if (!technician) return void draft.errors.push({ code: 'unknown-technician', path });
    if (!Object.hasOwn(service.prices, technician.id)) return void draft.errors.push({ code: 'not-offered', path });
  }
  const price = askedPrice(catalogue, service, request.technician, draft.currency);
  if (price === undefined) return void draft.errors.push({ code: 'no-price', path });

  const addOns = priceAddOns(catalogue, service, request, path, draft);
  if (!addOns) return;

  const by = technician ? ` — ${technician.name}` : '';
  const line: Item = {
    type: 'service',
    code: service.id,
    description: `${service.name}${by}`,
    technician: request.technician,
    quantity: request.tracks,
    unit: 'track',
    unitPrice: price.amount,
    amount: lineAmount(request.tracks, price.amount),
    vatRateBp: draft.vatRateBp,
    withVat: price.withVat,
    service: service.kind,
    name: service.name,
  };
  draft.lines.push(line, ...addOns.lines);

  draft.work.push({
    service: service.id,
    kind: service.kind,
    technician: request.technician,
    tracks: request.tracks,
    load: Math.max(0, service.load) * request.tracks + addOns.load,
  });
}

export { totals };

/** The order with these discounts, all of which apply together: its lines, in one basis, and their totals. */
function withDiscounts(catalogue: Catalogue, items: readonly Item[], discounts: ReturnType<typeof combinationsOf>[number], currency: Currency) {
  const { vatRateBp } = catalogue;
  const build = (gross: boolean) => {
    const lines = items.map((item): Item => {
      if (!gross || item.withVat) return item;
      const unitPrice = grossOfNet(item.unitPrice, vatRateBp);
      return { ...item, unitPrice, amount: lineAmount(item.quantity, unitPrice) };
    });
    const own = lines.filter((line) => line.service !== undefined);
    const sum = lines.reduce((total, line) => total + line.amount, 0);
    const discountable = own.map((line) => ({ service: line.service!, tracks: line.unit === 'track' ? line.quantity : 0, amount: line.amount }));
    return { gross, lines, own, sum, reductions: reductionsOf(discounts, discountable, { currency, vatRateBp, pricesIncludeVat: gross, sum }) };
  };
  let built = build(items.some((item) => item.withVat));
  if (!built.gross && built.reductions.some(({ discount }) => discount.value.kind === 'amount')) built = build(true);

  const { gross, lines, own, sum, reductions } = built;
  const lineOf = ({ discount, amount, tier }: Reduction): QuoteLine => {
    const { value, names } = discount;
    const base = { type: 'discount', code: discount.id, quantity: 1, unit: 'discount', unitPrice: -amount, amount: -amount, vatRateBp } as const;
    if (!tier) return { ...base, description: value.kind === 'percent' ? `${names.en} −${formatRate(value.rateBp)}` : names.en };
    const { name, quantity, technician } = own[tier.line]!;
    return { ...base, description: `${names.en} −${formatRate(tier.rateBp)} (${name}, ${quantity} tracks)`, ...(technician === undefined ? {} : { technician }) };
  };
  // A line's quantity discount stands under the line and its add-ons, the discounts of the whole order at the end.
  const out: QuoteLine[] = [];
  lines.forEach(({ withVat: _, service, name: __, ...line }, i) => {
    out.push(line);
    const next = lines[i + 1];
    if (next && next.service === undefined) return;
    const group = own.indexOf(lines.slice(0, i + 1).findLast((l) => l.service !== undefined)!);
    out.push(...reductions.filter(({ tier }) => tier?.line === group).map(lineOf));
  });
  out.push(...reductions.filter(({ tier }) => !tier).map(lineOf));
  const taken = reductions.reduce((total, reduction) => total + reduction.amount, 0);
  return { pricesIncludeVat: gross, lines: out, used: new Set(reductions.map(({ discount }) => discount.id)).size, ...totals(sum - taken, vatRateBp, gross) };
}

/**
 * Prices an order in the requested currency for a buyer: every problem in the request is reported, not only the
 * first. Without a buyer it is anybody, now. A discount that needs something of the buyer is left out rather than
 * guessed (`isOpenTo`), and one the order does not meet is not an error.
 */
export function quote(catalogue: Catalogue, request: QuoteRequest, buyer: Buyer = { now: Date.now() }): QuoteResult {
  const { currency } = request;
  const draft: Draft = { lines: [], work: [], errors: [], currency, vatRateBp: catalogue.vatRateBp, withVat: catalogue.pricesIncludeVat[currency] };
  const sessions = request.recording ?? [];
  const tracks = request.tracks ?? [];
  if (!sessions.length && !tracks.length) draft.errors.push({ code: 'empty', path: '' });

  sessions.forEach((session, i) => priceSession(catalogue, session, `recording[${i}]`, draft));
  tracks.forEach((line, i) => priceTracks(catalogue, line, `tracks[${i}]`, draft));
  if (draft.errors.length) return { ok: false, errors: draft.errors };

  const open = catalogue.discounts.filter((discount) => isOpenTo(discount, buyer));
  const { used: _, ...best } = combinationsOf(open)
    .map((discounts) => withDiscounts(catalogue, draft.lines, discounts, currency))
    .reduce((low, next) => (next.total < low.total || (next.total === low.total && next.used < low.used) ? next : low));
  return {
    ok: true,
    quote: {
      currency,
      vatRateBp: catalogue.vatRateBp,
      ...best,
      work: draft.work,
      ...(request.company ? { company: request.company } : {}),
    },
  };
}
