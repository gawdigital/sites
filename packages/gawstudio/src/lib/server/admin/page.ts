// The admin's `load` and actions, over what the route gives them: the Access application, the database and a clock.
// Each of them checks the request itself, before anything else: SvelteKit runs an action without the page's `load`,
// so a check in one place would leave the other open.
import { error, fail, redirect } from '@sveltejs/kit';

import { ADMIN } from '../../admin.ts';
import { CatalogueRepository, MAX_POSITION } from '../db/index.ts';
import type { TechnicianRecord } from '../db/index.ts';
import { STUDIO_RULES } from '../orders/index.ts';
import { admitted as checked, revisionOf } from './access.ts';
import type { AdminDeps, AdminEvent as Event } from './access.ts';
import { cnbRate } from './cnb.ts';
import type { CnbRate } from './cnb.ts';
import { detailsOf, errorsOf, fieldsets, hintsOf, listedPrices, othersOf, PRICE_FIELDS, valuesFrom, valuesOf } from './form.ts';
import type { Errors, Hints, ListedPrice, Values } from './form.ts';

/** What the visitor's last action did, named in the address it is answered with. */
const DONE = ['added', 'saved', 'on', 'off'] as const;
export type Done = (typeof DONE)[number];

/** A form as typed, with what is said beside its prices. */
export interface Typed {
  values: Values;
  /** What each price in `values` is with VAT, or without it when they are typed with it; minor units, by field. */
  others: Record<string, number>;
  hints: Hints;
}

/** A technician as the list shows one. */
export interface Listed {
  id: string;
  name: string;
  active: boolean;
  revision: number;
  /** Mixes a week. */
  capacity: number;
  /** By service (its id), in the services' order. */
  prices: ListedPrice[];
}

export interface AdminData {
  technicians: Listed[];
  /** The technician whose form is open; absent when the form adds one. */
  editing?: { id: string; name: string; revision: number };
  /** What the form starts with. */
  typed: Typed;
  /** The bank's rate the hints are made with; absent when it cannot be had. */
  rate?: CnbRate;
  vatRateBp: number;
  /** What a mastering takes of the capacity, in mixes. */
  masteringLoad: number;
  /** The form's prices: a service's id with its inputs. */
  services: ReturnType<typeof fieldsets>;
  done?: Done;
}

/** Why an action did nothing. What was typed comes back with it. */
export interface AdminFailure {
  form: 'technician' | 'switch';
  reason: 'invalid' | 'conflict';
  typed?: Typed;
  errors?: Errors;
  /**
   * The revision an `invalid` form was made from, which the corrected one has to send again: the stored one may be
   * somebody else's work that this visitor has not been told of.
   */
  revision?: number;
}

const listed = (technician: TechnicianRecord): Listed => ({
  id: technician.id,
  name: technician.name,
  active: technician.active,
  revision: technician.revision,
  capacity: technician.weeklyCapacity / 1000,
  prices: listedPrices(technician, PRICE_FIELDS),
});

const failure = (status: 400 | 409, data: AdminFailure) => fail(status, data);
/** Nobody is ever deleted, so only an address made up by hand comes here. */
const unknown = (): never => error(404, 'No such technician');
const done = (what: Done): never => redirect(303, `${ADMIN}?done=${what}`);

export function adminPage(deps: AdminDeps) {
  const admitted = async (event: Event) => new CatalogueRepository(await checked(deps, event));
  const rateNow = cnbRate(deps);
  const typedOf = async (values: Values): Promise<Typed> => ({ values, others: othersOf(values), hints: hintsOf(values, PRICE_FIELDS, await rateNow()) });

  return {
    async load(event: Event): Promise<AdminData> {
      const catalogue = await admitted(event);
      const [technicians, rate] = await Promise.all([catalogue.technicians(), rateNow()]);
      const id = event.url.searchParams.get('edit');
      const editing = id === null ? undefined : technicians.find((technician) => technician.id === id);
      if (id !== null && !editing) unknown();
      const last = event.url.searchParams.get('done');
      const next = Math.min(MAX_POSITION, Math.max(0, ...technicians.map((technician) => technician.position)) + 1);
      const what = DONE.find((name) => name === last);
      const values: Values = editing ? valuesFrom(editing) : { position: `${next}` };
      return {
        technicians: technicians.map(listed),
        ...(editing ? { editing: { id: editing.id, name: editing.name, revision: editing.revision } } : {}),
        typed: await typedOf(values),
        ...(rate ? { rate } : {}),
        vatRateBp: STUDIO_RULES.vatRateBp,
        masteringLoad: (STUDIO_RULES.services.find((service) => service.id === 'mastering')?.load ?? 0) / 1000,
        services: fieldsets(PRICE_FIELDS),
        ...(what ? { done: what } : {}),
      };
    },

    actions: {
      async add(event: Event) {
        const catalogue = await admitted(event);
        const values = valuesOf(await event.request.formData());
        const result = await catalogue.add((values.id ?? '').trim(), detailsOf(values));
        if (!result.ok) return failure(400, { form: 'technician', reason: 'invalid', typed: await typedOf(values), errors: errorsOf(result.problems) });
        return done('added');
      },

      /** Saves the technician named in the address (`?edit=`). */
      async save(event: Event) {
        const catalogue = await admitted(event);
        const form = await event.request.formData();
        const values = valuesOf(form);
        const revision = revisionOf(form);
        const result = await catalogue.update(event.url.searchParams.get('edit') ?? '', revision, detailsOf(values));
        if (result.ok) return done('saved');
        if (result.reason === 'invalid') return failure(400, { form: 'technician', reason: 'invalid', typed: await typedOf(values), errors: errorsOf(result.problems), revision });
        // The page comes back with the revision that is stored now: saved again, what was typed knowingly replaces it.
        if (result.reason === 'conflict') return failure(409, { form: 'technician', reason: 'conflict', typed: await typedOf(values) });
        return unknown();
      },

      /** Switches a technician off (`active` is `off`) or on. */
      async switch(event: Event) {
        const catalogue = await admitted(event);
        const form = await event.request.formData();
        const id = form.get('id');
        const active = form.get('active');
        if (typeof id !== 'string' || (active !== 'on' && active !== 'off')) error(400, 'Bad request');
        const result = await catalogue.setActive(id, revisionOf(form), active === 'on');
        if (result.ok) return done(active);
        return result.reason === 'conflict' ? failure(409, { form: 'switch', reason: 'conflict' }) : unknown();
      },
    },
  };
}
