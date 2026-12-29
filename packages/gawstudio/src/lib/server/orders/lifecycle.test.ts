import { describe, expect, test } from 'bun:test';

import {
  acceptsSources,
  canTransition,
  createOrder,
  deadline,
  EXAMPLE_SETTINGS,
  FLOWS,
  isFinal,
  nextStates,
  ORDER_STATES,
  overdue,
  overdueOrders,
  retentionEnds,
  retentionStart,
  transition,
} from './lifecycle.ts';
import type { Flow, Order, OrderState } from './lifecycle.ts';

const T0 = new Date('2026-11-24T10:00:00Z');
const hours = (n: number) => new Date(T0.getTime() + n * 3_600_000);

/** Every allowed transition, written out by hand: the table in the module is checked against this, pair by pair. */
const ALLOWED: Record<Flow, string[]> = {
  classic: [
    'draft > awaiting-payment',
    'draft > cancelled',
    'awaiting-payment > paid',
    'awaiting-payment > draft',
    'awaiting-payment > cancelled',
    'awaiting-payment > refunded',
    'paid > awaiting-files',
    'paid > in-queue',
    'paid > refunded',
    'awaiting-files > in-queue',
    'awaiting-files > refunded',
    'in-queue > in-progress',
    'in-queue > awaiting-files',
    'in-queue > refunded',
    'in-progress > delivered',
    'in-progress > in-queue',
    'in-progress > refunded',
    'delivered > closed',
    'delivered > refunded',
  ],
  ai: [
    'draft > awaiting-payment',
    'draft > cancelled',
    'awaiting-payment > paid',
    'awaiting-payment > draft',
    'awaiting-payment > cancelled',
    'awaiting-payment > refunded',
    'paid > awaiting-files',
    'paid > ai-draft',
    'paid > refunded',
    'awaiting-files > ai-draft',
    'awaiting-files > refunded',
    'ai-draft > review',
    'ai-draft > awaiting-files',
    'ai-draft > refunded',
    'review > delivered',
    'review > ai-draft',
    'review > adjusting',
    'review > in-queue',
    'review > awaiting-files',
    'review > refunded',
    'adjusting > delivered',
    'adjusting > refunded',
    'delivered > closed',
    'delivered > refunded',
  ],
  recording: [
    'draft > awaiting-payment',
    'draft > cancelled',
    'awaiting-payment > paid',
    'awaiting-payment > draft',
    'awaiting-payment > cancelled',
    'awaiting-payment > refunded',
    'paid > delivered',
    'paid > closed',
    'paid > refunded',
    'delivered > closed',
    'delivered > refunded',
  ],
};

const order = (flow: Flow, state: OrderState, more: Partial<Order> = {}): Order => ({
  id: 'o1',
  flow,
  state,
  stateSince: T0.toISOString(),
  history: [{ state, at: T0.toISOString() }],
  ...more,
});

/** Walks an order through states, failing on the first step that is refused. */
function walk(start: Order, ...states: OrderState[]): Order {
  return states.reduce((o, to, i) => {
    const result = transition(o, to, hours(i + 1));
    if (!result.ok) throw new Error(`${o.state} > ${to} refused`);
    return result.order;
  }, start);
}

describe('transitions', () => {
  for (const flow of FLOWS) {
    test(`every pair of states in the ${flow} flow is allowed or refused as listed`, () => {
      for (const from of ORDER_STATES) {
        for (const to of ORDER_STATES) {
          const allowed = ALLOWED[flow].includes(`${from} > ${to}`);
          expect(`${from} > ${to}: ${canTransition({ flow, state: from }, to)}`).toBe(`${from} > ${to}: ${allowed}`);
          expect(transition(order(flow, from), to, hours(1)).ok).toBe(allowed);
        }
      }
    });
  }

  test('a refused transition says so and leaves the order alone', () => {
    const o = order('classic', 'draft');
    expect(transition(o, 'delivered', hours(1))).toEqual({ ok: false, error: 'not-allowed' });
    expect(o.state).toBe('draft');
  });

  test('closed, cancelled and refunded are final', () => {
    for (const flow of FLOWS) {
      for (const state of ['closed', 'cancelled', 'refunded'] as const) {
        expect(isFinal({ flow, state })).toBe(true);
        expect(nextStates({ flow, state })).toEqual([]);
      }
      expect(isFinal({ flow, state: 'draft' })).toBe(false);
    }
  });

  test('a classic order runs from draft to closed, keeping its history', () => {
    const start = createOrder('o1', 'classic', T0);
    expect(start).toEqual({ id: 'o1', flow: 'classic', state: 'draft', stateSince: T0.toISOString(), history: [{ state: 'draft', at: T0.toISOString() }] });

    const done = walk(start, 'awaiting-payment', 'paid', 'awaiting-files', 'in-queue', 'in-progress', 'delivered', 'closed');
    expect(done.state).toBe('closed');
    expect(done.stateSince).toBe(hours(7).toISOString());
    expect(done.deliveredAt).toBe(hours(6).toISOString());
    expect(done.history.map((h) => h.state)).toEqual(['draft', 'awaiting-payment', 'paid', 'awaiting-files', 'in-queue', 'in-progress', 'delivered', 'closed']);
    // The order passed in is not changed.
    expect(start.history).toHaveLength(1);
  });

  test('an AI-assisted order is approved, re-run or adjusted in review', () => {
    const inReview = walk(createOrder('o2', 'ai', T0), 'awaiting-payment', 'paid', 'awaiting-files', 'ai-draft', 'review');
    expect(walk(inReview, 'delivered', 'closed').flow).toBe('ai');
    expect(walk(inReview, 'ai-draft', 'review', 'ai-draft', 'review', 'delivered').state).toBe('delivered');
    expect(walk(inReview, 'adjusting', 'delivered').deliveredAt).toBeDefined();
  });

  test('an AI-assisted order whose upload is unusable takes files again, with the full time to send them', () => {
    const inReview = walk(createOrder('o2', 'ai', T0), 'awaiting-payment', 'paid', 'awaiting-files', 'ai-draft', 'review');
    expect(acceptsSources(inReview)).toBe(false);
    const back = walk(inReview, 'awaiting-files');
    expect(acceptsSources(back)).toBe(true);
    expect(deadline(back, EXAMPLE_SETTINGS)).toEqual(new Date(Date.parse(back.stateSince) + 168 * 3_600_000));
    expect(walk(back, 'ai-draft', 'review', 'delivered').state).toBe('delivered');
  });

  test('an AI-assisted order converted in review continues as a classic one', () => {
    const converted = walk(createOrder('o3', 'ai', T0), 'awaiting-payment', 'paid', 'awaiting-files', 'ai-draft', 'review', 'in-queue');
    expect(converted).toMatchObject({ flow: 'classic', state: 'in-queue' });
    expect(walk(converted, 'in-progress', 'delivered', 'closed').state).toBe('closed');
    expect(canTransition(converted, 'review')).toBe(false);
  });

  test('a recording order is delivered and then closed', () => {
    const delivered = walk(createOrder('o4', 'recording', T0), 'awaiting-payment', 'paid', 'delivered');
    expect(delivered.deliveredAt).toBe(hours(3).toISOString());
    expect(walk(delivered, 'closed').state).toBe('closed');
    expect(walk(delivered, 'refunded').state).toBe('refunded');
  });

  test('a recording order with nothing to deliver closes once paid', () => {
    expect(walk(createOrder('o4', 'recording', T0), 'awaiting-payment', 'paid', 'closed').state).toBe('closed');
  });
});

describe('deadlines', () => {
  test('a step is due its hours after the order entered it', () => {
    const o = order('classic', 'awaiting-payment');
    expect(deadline(o, EXAMPLE_SETTINGS)).toEqual(hours(72));
    expect(overdue(o, EXAMPLE_SETTINGS, hours(72))).toBe(false);
    expect(overdue(o, EXAMPLE_SETTINGS, new Date(hours(72).getTime() + 1))).toBe(true);
  });

  test('a delivered recording is due to be closed like the other flows', () => {
    for (const flow of FLOWS) expect(deadline(order(flow, 'delivered'), EXAMPLE_SETTINGS)).toEqual(hours(336));
  });

  test('the hours are the flow\'s own', () => {
    expect(deadline(order('ai', 'paid'), EXAMPLE_SETTINGS)).toEqual(hours(1));
    expect(deadline(order('classic', 'paid'), EXAMPLE_SETTINGS)).toEqual(hours(24));
    // The customer has as long to send the files in either flow.
    for (const flow of ['classic', 'ai'] as const) expect(deadline(order(flow, 'awaiting-files'), EXAMPLE_SETTINGS)).toEqual(hours(168));
    expect(deadline(order('ai', 'ai-draft'), EXAMPLE_SETTINGS)).toEqual(hours(2));
    expect(deadline(order('ai', 'review'), EXAMPLE_SETTINGS)).toEqual(hours(48));
  });

  test('the deadline restarts with each step', () => {
    const paid = walk(order('ai', 'awaiting-payment'), 'paid');
    expect(deadline(paid, EXAMPLE_SETTINGS)).toEqual(hours(2));
  });

  test('work without hours is due by the end of the expected delivery date in Prague', () => {
    const o = order('classic', 'in-progress', { expectedDelivery: '2026-12-01' });
    expect(deadline(o, EXAMPLE_SETTINGS)!.toISOString()).toBe('2026-12-01T23:00:00.000Z');
    expect(overdue(o, EXAMPLE_SETTINGS, new Date('2026-12-01T22:59:00Z'))).toBe(false);
    expect(overdue(o, EXAMPLE_SETTINGS, new Date('2026-12-01T23:00:01Z'))).toBe(true);
    expect(deadline(order('ai', 'adjusting', { expectedDelivery: '2026-12-01' }), EXAMPLE_SETTINGS)).toEqual(deadline(o, EXAMPLE_SETTINGS));
  });

  test('hours in the settings come before the expected date', () => {
    const settings = { ...EXAMPLE_SETTINGS, deadlineHours: { ...EXAMPLE_SETTINGS.deadlineHours, classic: { 'in-queue': 5 } } };
    expect(deadline(order('classic', 'in-queue', { expectedDelivery: '2026-12-01' }), settings)).toEqual(hours(5));
  });

  test('a step with neither has no deadline and is never overdue', () => {
    const o = order('classic', 'in-queue');
    expect(deadline(o, EXAMPLE_SETTINGS)).toBeUndefined();
    expect(overdue(o, EXAMPLE_SETTINGS, hours(100_000))).toBe(false);
    // The expected date is the work's deadline, not the payment's.
    expect(deadline(order('classic', 'draft', { expectedDelivery: '2026-12-01' }), EXAMPLE_SETTINGS)).toBeUndefined();
  });

  test('a final order is never overdue, whatever the settings say', () => {
    const settings = { ...EXAMPLE_SETTINGS, deadlineHours: { ...EXAMPLE_SETTINGS.deadlineHours, classic: { closed: 1 } } };
    expect(overdue(order('classic', 'closed'), settings, hours(10))).toBe(false);
  });

  test('the admin sees the overdue orders, the longest overdue first', () => {
    const orders = [
      order('classic', 'awaiting-payment', { id: 'waiting' }),
      order('ai', 'review', { id: 'review' }),
      order('ai', 'ai-draft', { id: 'draft' }),
      order('classic', 'closed', { id: 'closed' }),
    ];
    expect(overdueOrders(orders, EXAMPLE_SETTINGS, hours(1)).map((o) => o.id)).toEqual([]);
    expect(overdueOrders(orders, EXAMPLE_SETTINGS, hours(50)).map((o) => o.id)).toEqual(['draft', 'review']);
    expect(overdueOrders(orders, EXAMPLE_SETTINGS, hours(100)).map((o) => o.id)).toEqual(['draft', 'review', 'waiting']);
  });
});

describe('uploading source files', () => {
  test('opens with the payment and ends when the work starts', () => {
    expect(ORDER_STATES.filter((state) => acceptsSources({ state }))).toEqual(['paid', 'awaiting-files', 'in-queue']);
  });
});

describe('file retention', () => {
  test('files are kept 30 whole Prague days after the day of delivery', () => {
    const delivered = order('classic', 'delivered', { deliveredAt: '2026-11-24T10:00:00.000Z' });
    expect(retentionEnds(delivered, EXAMPLE_SETTINGS)!.toISOString()).toBe('2026-12-24T23:00:00.000Z');
  });

  test('the day of delivery is Prague\'s, and the clock change in between does not shift the end', () => {
    // 23:30 UTC on the 9th is already the 10th in Prague.
    expect(retentionEnds(order('classic', 'delivered', { deliveredAt: '2026-03-09T23:30:00.000Z' }), EXAMPLE_SETTINGS)!.toISOString()).toBe('2026-04-09T22:00:00.000Z');
  });

  test('the days are a setting', () => {
    expect(retentionEnds(order('classic', 'delivered', { deliveredAt: '2026-11-24T10:00:00.000Z' }), { retentionDays: 7 })!.toISOString()).toBe('2026-12-01T23:00:00.000Z');
  });

  test('an order that ended without a delivery keeps its files from that moment', () => {
    const ended = [
      walk(createOrder('o1', 'ai', T0), 'cancelled'),
      walk(createOrder('o2', 'classic', T0), 'awaiting-payment', 'paid', 'awaiting-files', 'in-queue', 'refunded'),
      walk(createOrder('o3', 'recording', T0), 'awaiting-payment', 'refunded'),
      walk(createOrder('o4', 'recording', T0), 'awaiting-payment', 'paid', 'closed'),
    ];
    for (const o of ended) {
      expect(retentionStart(o)).toEqual(new Date(o.stateSince));
      expect(retentionEnds(o, EXAMPLE_SETTINGS)!.toISOString()).toBe('2026-12-24T23:00:00.000Z');
    }
  });

  test('a later close or refund does not move the start from the delivery', () => {
    for (const flow of FLOWS) {
      const delivered = walk(order(flow, flow === 'classic' ? 'in-progress' : flow === 'ai' ? 'review' : 'paid'), 'delivered');
      for (const end of ['closed', 'refunded'] as const) {
        const result = transition(delivered, end, hours(200));
        expect(result.ok && retentionStart(result.order)).toEqual(hours(1));
      }
    }
  });

  test('nothing is kept on a clock before delivery', () => {
    expect(retentionEnds(order('classic', 'in-progress'), EXAMPLE_SETTINGS)).toBeUndefined();
    const done = walk(order('classic', 'in-progress'), 'delivered', 'closed');
    expect(retentionEnds(done, EXAMPLE_SETTINGS)!.toISOString()).toBe('2026-12-24T23:00:00.000Z');
  });
});

describe('a payment that cannot be honoured', () => {
  test('an order awaiting its payment is refunded without ever being paid', () => {
    for (const flow of FLOWS) {
      const refunded = walk(order(flow, 'awaiting-payment'), 'refunded');
      expect(refunded.history.map((entry) => entry.state)).toEqual(['awaiting-payment', 'refunded']);
      expect(isFinal(refunded)).toBe(true);
    }
  });

  test('a draft cannot be refunded: nothing was paid', () => {
    expect(canTransition({ flow: 'recording', state: 'draft' }, 'refunded')).toBe(false);
  });
});
