// The admin's page of the recording prices, as `page.ts` is the technicians': its `load` and its one action over the
// same inputs, each of which checks the request itself before anything else. The list belongs to nobody, so there is
// one form and nothing to add or switch off.
import { fail, redirect } from '@sveltejs/kit';

import { RECORDING } from '../../admin.ts';
import { RecordingRepository } from '../db/index.ts';
import { RECORDING_KINDS, STUDIO_RULES } from '../orders/index.ts';
import type { Prices, RecordingKind } from '../orders/index.ts';
import { admitted as checked, revisionOf } from './access.ts';
import type { AdminDeps, AdminEvent as Event } from './access.ts';
import { cnbRate } from './cnb.ts';
import type { CnbRate } from './cnb.ts';
import { DEPOSIT_FIELDS, depositField, depositIn, depositValues, fieldsets, hintsOf, inputsOf, listedPrices, othersOf, priceField, pricesIn, priceValues, VAT, valuesOf } from './form.ts';
import type { Errors, ListedPrice, Values } from './form.ts';
import type { Typed } from './page.ts';

const INPUTS = inputsOf<RecordingKind>(RECORDING_KINDS);

export interface RecordingData {
  /** What is stored now: by kind, those with a price only. */
  prices: ListedPrice[];
  /** What is held while the studio is rented without our technician; none in a currency without one. */
  deposit: Prices;
  depositFields: typeof DEPOSIT_FIELDS;
  revision: number;
  typed: Typed;
  rate?: CnbRate;
  vatRateBp: number;
  /** The form's prices: a kind with its inputs. */
  kinds: ReturnType<typeof fieldsets>;
  /** How long a block and a day are. */
  hours: { block: number; day: number };
  done: boolean;
}

/** Why nothing was saved. What was typed comes back with it, and an `invalid` form's own revision (see `page.ts`). */
export interface RecordingFailure {
  reason: 'invalid' | 'conflict';
  typed: Typed;
  errors?: Errors;
  revision?: number;
}

const failure = (status: 400 | 409, data: RecordingFailure) => fail(status, data);

export function recordingPage(deps: AdminDeps) {
  const admitted = async (event: Event) => new RecordingRepository(await checked(deps, event), deps.now);
  const rateNow = cnbRate(deps);
  const typedOf = async (values: Values): Promise<Typed> => ({ values, others: othersOf(values, INPUTS), hints: hintsOf(values, INPUTS, await rateNow()) });

  return {
    async load(event: Event): Promise<RecordingData> {
      const repository = await admitted(event);
      const [{ revision, deposit, ...stored }, rate] = await Promise.all([repository.read(), rateNow()]);
      const { block, day } = STUDIO_RULES.recording!;
      return {
        prices: listedPrices(stored, INPUTS),
        deposit,
        depositFields: DEPOSIT_FIELDS,
        revision,
        typed: await typedOf({ ...priceValues(stored, INPUTS), ...depositValues(deposit) }),
        ...(rate ? { rate } : {}),
        vatRateBp: STUDIO_RULES.vatRateBp,
        kinds: fieldsets(INPUTS),
        hours: { block: block.hours, day: day.hours },
        done: event.url.searchParams.has('done'),
      };
    },

    actions: {
      async save(event: Event) {
        const repository = await admitted(event);
        const form = await event.request.formData();
        const values = valuesOf(form, [VAT, ...[...INPUTS, ...DEPOSIT_FIELDS].map(({ field }) => field)]);
        const revision = revisionOf(form);
        // A form opened before there was a deposit has no field for it, which is not the same as an empty one.
        const withDeposit = DEPOSIT_FIELDS.some(({ field }) => form.has(field));
        const result = await repository.update(
          revision,
          pricesIn(values, INPUTS).map(({ item, ...price }) => ({ kind: item, ...price })),
          withDeposit ? depositIn(values) : undefined,
        );
        if (result.ok) redirect(303, `${RECORDING}?done`);
        const typed = await typedOf(withDeposit ? values : { ...values, ...depositValues(await repository.deposit()) });
        // The page comes back with the revision that is stored now: saved again, what was typed knowingly replaces it.
        if (result.reason === 'conflict') return failure(409, { reason: 'conflict', typed });
        return failure(400, { reason: 'invalid', typed, errors: Object.fromEntries(result.problems.map(({ kind, currency }) => [kind === 'deposit' ? depositField(currency) : priceField(kind, currency), 'price'])), revision });
      },
    },
  };
}
