// The admin's page of the discounts, as `page.ts` is the technicians': its `load` and actions over the same inputs,
// each of which checks the request itself before anything else.
import { error, fail, redirect } from '@sveltejs/kit';

import { DISCOUNTS } from '../../admin.ts';
import { CatalogueRepository, DiscountRepository } from '../db/index.ts';
import type { DiscountRecord } from '../db/index.ts';
import { APPLICATIONS, AUDIENCES, currentOffer, DISCOUNTED_SERVICES, soldIn } from '../orders/index.ts';
import type { Discount } from '../orders/index.ts';
import { admitted as checked, revisionOf } from './access.ts';
import type { AdminDeps, AdminEvent as Event } from './access.ts';
import { discountDetailsOf, discountValuesFrom, discountValuesOf, fieldProblemsOf, KINDS, requiredField, serviceField, TIERS } from './discount-form.ts';
import type { FieldProblems } from './discount-form.ts';
import type { Values } from './form.ts';
import { templateOf, TEMPLATES } from './templates.ts';
import type { Template } from './templates.ts';

const DONE = ['added', 'saved', 'on', 'off', 'removed'] as const;

/** A discount as the list shows one. */
export interface ListedDiscount extends Omit<Discount, 'active'> {
  revision: number;
  /** `spent`: running, but its total limit is reached. */
  state: 'off' | 'planned' | 'running' | 'ended' | 'spent';
  active: boolean;
  code?: string;
  customers: number;
  /** Orders that have it, and those of them that count towards its limit. */
  used: number;
  inUse: number;
  /** Whether it is the one on the offer page now. */
  offered: boolean;
}

export interface DiscountsData {
  discounts: ListedDiscount[];
  /** The discount whose form is open; absent when the form adds one. */
  editing?: { id: string; revision: number; active: boolean; used: number };
  templates: readonly Template[];
  /** The template a new one starts from. */
  template?: Template;
  values: Values;
  /** The form's choices. A discount that was open to everybody cannot be put behind a code any more. */
  choices: { kinds: readonly string[]; applications: readonly string[]; audiences: readonly string[]; tiers: typeof TIERS; services: { id: Discount['services'][number]; field: string; required: string }[] };
  done?: (typeof DONE)[number];
}

/** Why an action did nothing. What was typed comes back with it, and an `invalid` form's own revision (see `page.ts`). */
export interface DiscountsFailure {
  form: 'discount' | 'switch' | 'remove';
  reason: 'invalid' | 'conflict' | 'used';
  values?: Values;
  problems?: FieldProblems;
  revision?: number;
}

function stateOf({ active, validFrom, validTo, totalLimit, inUse }: DiscountRecord, now: number): ListedDiscount['state'] {
  if (!active) return 'off';
  if (now < validFrom) return 'planned';
  if (validTo !== undefined && now >= validTo) return 'ended';
  return totalLimit !== undefined && inUse >= totalLimit ? 'spent' : 'running';
}

const failure = (status: 400 | 409, data: DiscountsFailure) => fail(status, data);
const unknown = (): never => error(404, 'No such discount');
const done = (what: (typeof DONE)[number]): never => redirect(303, `${DISCOUNTS}?done=${what}`);

export function discountsPage(deps: AdminDeps) {
  const admitted = async (event: Event) => new DiscountRepository(await checked(deps, event), deps.now);

  return {
    async load(event: Event): Promise<DiscountsData> {
      const db = await checked(deps, event);
      const repository = new DiscountRepository(db, deps.now);
      const [stored, history, catalogue] = await Promise.all([repository.all(), repository.history(), new CatalogueRepository(db).read()]);
      const now = deps.now();
      const id = event.url.searchParams.get('edit');
      const editing = id === null ? undefined : stored.find((discount) => discount.id === id);
      if (id !== null && !editing) unknown();
      const template = editing ? undefined : (TEMPLATES.find((name) => name === event.url.searchParams.get('new')) ?? undefined);
      const what = DONE.find((name) => name === event.url.searchParams.get('done'));
      const offered = currentOffer(stored, soldIn(catalogue), { now, history })?.id;
      return {
        discounts: stored.map((record) => ({ ...record, customers: record.customers.length, state: stateOf(record, now), offered: record.id === offered })),
        ...(editing ? { editing: { id: editing.id, revision: editing.revision, active: editing.active, used: editing.used } } : {}),
        templates: TEMPLATES,
        ...(template ? { template } : {}),
        values: discountValuesFrom(editing ?? templateOf(template ?? 'campaign', now)),
        choices: {
          kinds: KINDS,
          applications: APPLICATIONS.filter((application) => application !== 'code' || !editing || editing.application === 'code'),
          audiences: AUDIENCES,
          tiers: TIERS,
          services: DISCOUNTED_SERVICES.map((service) => ({ id: service, field: serviceField(service), required: requiredField(service) })),
        },
        ...(what ? { done: what } : {}),
      };
    },

    actions: {
      async add(event: Event) {
        const repository = await admitted(event);
        const values = discountValuesOf(await event.request.formData());
        const details = discountDetailsOf(values) ?? error(400, 'Bad request');
        const result = await repository.add(details);
        if (!result.ok) return failure(400, { form: 'discount', reason: 'invalid', values, problems: fieldProblemsOf(result.problems) });
        return done('added');
      },

      /** Saves the discount named in the address (`?edit=`). */
      async save(event: Event) {
        const repository = await admitted(event);
        const form = await event.request.formData();
        const values = discountValuesOf(form);
        const details = discountDetailsOf(values) ?? error(400, 'Bad request');
        const revision = revisionOf(form);
        const result = await repository.update(event.url.searchParams.get('edit') ?? '', revision, details);
        if (result.ok) return done('saved');
        if (result.reason === 'invalid') return failure(400, { form: 'discount', reason: 'invalid', values, problems: fieldProblemsOf(result.problems), revision });
        if (result.reason === 'conflict') return failure(409, { form: 'discount', reason: 'conflict', values });
        return unknown();
      },

      /** Switches a discount off (`active` is `off`) or on. */
      async switch(event: Event) {
        const repository = await admitted(event);
        const form = await event.request.formData();
        const id = form.get('id');
        const active = form.get('active');
        if (typeof id !== 'string' || (active !== 'on' && active !== 'off')) error(400, 'Bad request');
        const result = await repository.setActive(id, revisionOf(form), active === 'on');
        if (result.ok) return done(active);
        return result.reason === 'conflict' ? failure(409, { form: 'switch', reason: 'conflict' }) : unknown();
      },

      /** Deletes a discount no order has ever had. */
      async remove(event: Event) {
        const repository = await admitted(event);
        const form = await event.request.formData();
        const id = form.get('id');
        if (typeof id !== 'string') error(400, 'Bad request');
        const result = await repository.remove(id, revisionOf(form));
        if (result.ok) return done('removed');
        return result.reason === 'not-found' ? unknown() : failure(409, { form: 'remove', reason: result.reason });
      },
    },
  };
}
