// What the checkout needs kept, and the in-memory store the tests run on. The database (or Durable Object) is
// the caller's; the comments say which operations must be atomic there.
import { EMPTY_STATE } from '../booking/index.ts';
import type { BookingState } from '../booking/index.ts';
import type { DiscountClaim } from '../db/discounts.ts';
import { isFinal } from '../orders/index.ts';
import type { DiscountHistory } from '../orders/index.ts';
import { isFinal as isFinalPayment } from '../payments/index.ts';
import type { Checkout } from './types.ts';

/**
 * An order was not stored because one of its discounts has none left for it: the last use went to another order, or
 * the customer has placed another one, since the price was made. Or the discount has been deleted since.
 */
export class DiscountSpent extends Error {
  constructor() {
    super('checkout: a discount of this order is used up or gone');
    this.name = 'DiscountSpent';
  }
}

export interface CheckoutStore {
  /** The booking state as it is now, for reading what is offered. Never write what was read here: use `updateBooking`. */
  booking(): Promise<BookingState>;

  /**
   * Applies a pure change to the booking state and stores the result, atomically: no other change may run
   * between the read and the write. This is the serialised point that makes one slot impossible to pay twice.
   *
   * `ids` names the holds and sessions the change looks up by id (`hold`, `confirm`, `confirmLate`). A store
   * that leaves sessions which are over out of the state it reads must still read the sessions with these ids,
   * whenever they ended: an id is unique for good, and confirming again returns the session it gave.
   */
  updateBooking<T>(change: (state: BookingState) => { state: BookingState; result: T }, options?: { ids?: readonly string[] }): Promise<T>;

  get(orderId: string): Promise<Checkout | undefined>;

  /** What is known of a customer that a discount can depend on, by their normalised address. */
  history(email: string): Promise<DiscountHistory>;

  /**
   * Stores a new checkout unless its order id is taken (a unique key): `false` then. The discounts in its price are
   * used by the same step: each is counted against its limits as they are at that instant, atomically, and when one
   * has none left, or is there no more, nothing is stored and it throws `DiscountSpent`. A use counts while the order is neither cancelled
   * nor refunded, so the save that cancels an order returns it.
   */
  insert(checkout: Checkout, claims?: readonly DiscountClaim[]): Promise<boolean>;

  /**
   * Stores a changed checkout if the stored one still has the `version` this copy was read with, atomically
   * (`UPDATE … WHERE version = ?`), and returns it with the next version; `undefined` when someone else saved
   * first. Two deliveries of one notification cannot both act on an order because of this.
   */
  save(checkout: Checkout): Promise<Checkout | undefined>;

  /** Every checkout `isUnfinished` holds for: what the sweep looks through. */
  unfinished(): Promise<Checkout[]>;
}

/**
 * Whether a checkout may still need something: its order is not in a final state, or it is open (`isOpen`), as a
 * cancelled order is whose payment has not ended. A database keeps this as an indexed column, set on every save;
 * an order that a person moves past the checkout keeps the old value until the sweep saves it.
 */
export function isUnfinished(checkout: Checkout): boolean {
  return !isFinal(checkout.order) || isOpen(checkout);
}

/**
 * Whether the checkout still works with the customer's details: a payment can still arrive, a paid order's
 * settlement or its refund is still to be made, or an e-mail is still to be handed out. Together with an order that
 * still awaits its payment, this is when an order must not be anonymised (`OrderRepository.anonymise`); a database
 * keeps it as a column like `isUnfinished`, which is wider: it also holds for a settled order that is still being
 * worked on.
 */
export function isOpen({ payment, settlement, refund, outbox }: Checkout): boolean {
  return (payment !== undefined && !isFinalPayment(payment.status)) || (settlement !== undefined && !settlement.done) || refund?.state === 'pending' || outbox !== undefined;
}

export class MemoryCheckoutStore implements CheckoutStore {
  readonly checkouts = new Map<string, Checkout>();
  /** The discounts in each order's price. */
  readonly uses = new Map<string, readonly string[]>();
  /** The addresses each discount for chosen customers is for, by its id. */
  readonly invited = new Map<string, readonly string[]>();
  state: BookingState = EMPTY_STATE;

  async booking() {
    return this.state;
  }

  async updateBooking<T>(change: (state: BookingState) => { state: BookingState; result: T }, _options?: { ids?: readonly string[] }) {
    // Keeps every session, so `ids` needs no extra reading. Read, changed and written without an `await` between: one tick, as a Durable Object's single thread.
    const { state, result } = change(this.state);
    this.state = state;
    return result;
  }

  async get(orderId: string) {
    const found = this.checkouts.get(orderId);
    return found && structuredClone(found);
  }

  #history(email: string): DiscountHistory {
    const live = [...this.checkouts.values()].filter(({ order }) => order.state !== 'cancelled' && order.state !== 'refunded');
    const uses: Record<string, { customer: number; total: number }> = {};
    for (const { order, customer } of live)
      for (const id of this.uses.get(order.id) ?? []) {
        const use = (uses[id] ??= { customer: 0, total: 0 });
        use.total += 1;
        if (customer.email === email) use.customer += 1;
      }
    return {
      uses,
      ordered: live.some(({ customer }) => customer.email === email),
      invited: [...this.invited].filter(([, emails]) => emails.includes(email)).map(([id]) => id),
    };
  }

  async history(email: string) {
    return this.#history(email);
  }

  async insert(checkout: Checkout, claims: readonly DiscountClaim[] = []) {
    if (this.checkouts.has(checkout.order.id)) return false;
    // Counted and stored in one tick, as the transaction of a database.
    const { uses, ordered } = this.#history(checkout.customer.email);
    for (const { id, firstOrder, customerLimit = Infinity, totalLimit = Infinity } of claims) {
      const { customer = 0, total } = uses[id] ?? { total: 0 };
      if (total >= totalLimit || customer >= customerLimit || (firstOrder && ordered)) throw new DiscountSpent();
    }
    this.uses.set(checkout.order.id, claims.map(({ id }) => id));
    this.checkouts.set(checkout.order.id, structuredClone(checkout));
    return true;
  }

  async save(checkout: Checkout) {
    const stored = this.checkouts.get(checkout.order.id);
    if (!stored || stored.version !== checkout.version) return undefined;
    const next = structuredClone({ ...checkout, version: checkout.version + 1 });
    this.checkouts.set(checkout.order.id, next);
    return structuredClone(next);
  }

  async unfinished() {
    return [...this.checkouts.values()].filter(isUnfinished).map((each) => structuredClone(each));
  }
}
