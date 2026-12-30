// What the checkout keeps, what it is given and what it hands back. Plain data throughout: a `Checkout` can be
// stored as JSON, and every side effect the caller must carry out is a value in a list, never an action taken here.
import type { AuthSettings, AuthStore } from '../auth/index.ts';
import type { BookingContext, Interval, Refusal, Session, SlotKind } from '../booking/index.ts';
import type { InvoicingError, InvoicingProvider, PaymentMethod } from '../invoicing/index.ts';
import type { Catalogue, CompanyDetails, Currency, Flow, Order, OrderSettings, OrderState, Quote, QuoteLine, TrackRequest } from '../orders/index.ts';
import type { NotificationAck, PaymentOutcome, PaymentProvider, PaymentRecord, ReturnUrls } from '../payments/index.ts';
import type { CheckoutStore } from './store.ts';

/** The site's locales: the language of the provider's payment page, of the invoice and of the e-mails. */
export const LANGUAGES = ['en', 'de', 'cs'] as const;
export type Language = (typeof LANGUAGES)[number];

/** An amount in minor units in one of the studio's currencies. */
export interface Amount {
  amount: number;
  currency: Currency;
}

export interface Customer {
  /** Normalised (`normaliseEmail`). */
  email: string;
  name: string;
  language: Language;
}

/** The slot a customer picked, by its instants (epoch milliseconds); `technicianId` is `null` for "anyone". */
export interface SlotChoice extends Interval {
  technicianId: string | null;
}

/**
 * A cart as the order form sends it. One order is one kind of work: either one recording session, or mix and
 * mastering tracks, or AI-assisted tracks; a cart that mixes them is refused (see `startCheckout`).
 */
export interface CheckoutRequest {
  /**
   * The order's id, made by the caller (a random one, put into the form when it is rendered) so that the same
   * form sent twice is the same order: it is the idempotency key, the payment's reference and the hold's id.
   */
  orderId: string;
  customer: { email: string; name: string; language: Language };
  currency: Currency;
  recording?: SlotChoice;
  tracks?: readonly TrackRequest[];
  company?: CompanyDetails;
  /** The discounts the visitor has taken, by id: what the discount cookie holds (`../discount-cookie.ts`). */
  unlocked?: readonly string[];
  /**
   * The total with VAT that the customer was shown, minor units. An order that would cost more is refused with its
   * price (`price-changed`): a discount may have ended or run out since, or not be for this customer. One that costs
   * less goes through. Every page that shows a total must send it.
   */
  expectedTotal?: number;
}

/** The held slot of a recording order. */
export interface HeldSlot extends SlotChoice {
  kind: SlotKind;
  /** When the hold runs out; a payment that arrives later is the "after expiry" case. */
  holdExpiresAt: number;
}

/** A step of the invoice chain, for the error report. */
export type InvoiceStep = 'customer' | 'invoice' | 'payment' | 'email';

/**
 * What a paid order still owes, step by step. Every step writes its marker when it has succeeded, so the work
 * can stop anywhere and be taken up again by the next notification or the next sweep.
 */
export interface Settlement {
  /**
   * The session of a recording order: `confirmed` from its hold, `rebooked` when the hold had run out and the
   * slot was still free, `lost` when it was not (the payment is then refunded); `none` for other orders.
   */
  booking: 'none' | 'pending' | 'confirmed' | 'rebooked' | 'lost';
  accountId?: string;
  invoiceCustomerId?: string;
  invoiceId?: string;
  invoiceUrl?: string;
  /** The payment is recorded on the invoice. */
  invoicePaid?: boolean;
  /** The invoicing provider was asked to e-mail the invoice. */
  invoiceEmailed?: boolean;
  /** The order's magic link was issued and the confirmation handed to the caller. */
  confirmed?: boolean;
  /** Why the invoice chain last stopped; cleared when it completes. */
  lastError?: { step: InvoiceStep; kind: InvoicingError['kind']; message: string; at: number };
  /** Nothing left to do. */
  done: boolean;
}

/**
 * Money to return. `pending`: the provider is still to be asked (again); `done`: returned; `manual`: the provider
 * refused or kept failing, and a person must settle it.
 */
export interface Refund {
  reason: 'slot-lost';
  /** The booking's refusal that lost the slot. */
  detail: Refusal;
  amount: Amount;
  state: 'pending' | 'done' | 'manual';
  /** Counted before the provider is asked, so an attempt that died counts too. */
  attempts: number;
  /**
   * An attempt ended without the provider's answer (it could not be reached, or the request making it died): the
   * money may be back already. A refusal after that says nothing, so a person must look before paying it back.
   */
  uncertain?: boolean;
  lastError?: string;
}

/** Everything about one order's way through the checkout: the unit the store keeps. */
export interface Checkout {
  /** Counts the saves; the store refuses a save made from an older copy (see `CheckoutStore.save`). */
  version: number;
  /** The request it was made from, canonically: the same id with another cart is refused. */
  fingerprint: string;
  createdAt: number;
  order: Order;
  customer: Customer;
  quote: Quote;
  slot?: HeldSlot;
  /** The confirmed session of a recording order. */
  session?: Session;
  payment?: PaymentRecord;
  /**
   * A request is opening the order's payment at the provider, since `at`: stored before the provider is called,
   * so that a second request for the same order answers `busy` instead of opening a second payment. Cleared when
   * the payment is recorded or could not be opened; one older than `PAYMENT_CLAIM_MS` is taken over.
   */
  paymentClaim?: { at: number };
  /** When the sweep last asked the provider about a payment that had not ended then: how long it waits to ask again. */
  paymentAskedAt?: number;
  /** Where the customer pays: returned again when the form is sent again. */
  redirectUrl?: string;
  settlement?: Settlement;
  refund?: Refund;
  /**
   * A run is working at the providers for this order (the invoice chain, or the refund), since `at`: stored
   * before each call and let go when the work stops, so that another notification or sweep leaves it alone. One
   * older than `WORK_CLAIM_MS` belongs to a run that died or hangs and is taken over; `id` is how that run then
   * learns it lost the work.
   */
  workClaim?: { id: string; at: number };
  /**
   * Effects that a save made due and that no run is known to have handed out: stored by that save, struck out by
   * the next one of the same run (`commit`). Left behind by a run that died or lost the store in between, they are
   * handed out by the next. The confirmation is kept without its sign-in token. Left out when there are none.
   */
  outbox?: { id: string; effects: Effect[] }[];
  /** The studio alerts already raised, so a notification delivered again does not raise them again. */
  alerts: string[];
}

export type AlertProblem =
  /** A paid recording slot could not be confirmed; the payment is being refunded. */
  | 'slot-lost'
  /** The refund did not go through and will not be tried again. */
  | 'refund-failed'
  /** The provider contradicts a final status (paid after cancelled, or the reverse). */
  | 'payment-conflict'
  /** An event that is not about the order's payment as it was created (another id, amount, currency, a test payment). */
  | 'payment-mismatch'
  /** A payment came for an order that was cancelled before: a person decides what becomes of the money. */
  | 'closed-order-paid'
  /** A notification for a reference no order has. */
  | 'unknown-order'
  /** An authentic notification about a test payment where real ones are taken, or the reverse: ignored. */
  | 'payment-mode-mismatch'
  /** The invoice's total is not what was paid. */
  | 'invoice-total-mismatch';

/** Who an e-mail is for. The studio's own address is the caller's secret (`MAIL_TO`), never data here. */
export type Recipient = { kind: 'customer'; email: string; name: string; language: Language } | { kind: 'studio' };

interface EmailOf<Template extends string, Data> {
  type: 'email';
  /** Stable per order and template, and for a studio alert per payment and what is said of it: a key to de-duplicate on. */
  id: string;
  to: Recipient;
  template: Template;
  data: Data;
}

/** An e-mail to send, as data: the caller words it (translations) and sends it. */
export type Email =
  | EmailOf<
      'order-confirmed',
      {
        orderId: string;
        flow: Flow;
        lines: QuoteLine[];
        total: Amount;
        session?: Session;
        /** The order's sign-in link: build its URL with `magicLinkUrl`. The token exists nowhere else. */
        link: { token: string; expiresAt: number };
        /** The invoice's public page, when the invoice was issued before this e-mail. */
        invoiceUrl?: string;
      }
    >
  | EmailOf<'payment-not-completed', { orderId: string; reason: 'cancelled' | 'expired'; slot?: Interval }>
  | EmailOf<'slot-lost', { orderId: string; slot: Interval; amount: Amount }>
  | EmailOf<'studio-new-order', { orderId: string; flow: Flow; total: Amount; customer: { name: string; email: string }; session?: Session }>
  | EmailOf<'studio-alert', { orderId?: string; problem: AlertProblem; detail: string }>;

/**
 * What the caller must do after a step. `order-paid` is the hook for what is not an e-mail: writing a recording
 * session into the calendar. The confirmation e-mail's link leads to the upload; an AI draft starts once the files
 * are there.
 */
export type Effect = Email | { type: 'order-paid'; id: string; orderId: string; flow: Flow; session?: Session };

export interface CheckoutSettings {
  orders: OrderSettings;
  auth: AuthSettings;
  /** Whether test payments count: only where the gateway runs in test mode. */
  acceptTestPayments: boolean;
  /** What the customer sees on the provider's page; Comgate takes 16 characters at most. */
  paymentLabel: string;
  /**
   * After how many minutes the provider gives up on an unpaid payment; the provider's default when left out. A
   * provider has bounds (`PaymentProvider.expiryMinutes`; Comgate: 30 minutes at least), and the booking holds a
   * slot for `holdMinutes` (10 by default): `checkoutReport` says what the two values mean together.
   */
  paymentExpiryMinutes?: number;
  /** The tag that marks the studio's documents in the shared invoicing account. */
  invoiceTag: string;
  /** Printed before the invoice's lines: the place to name the brand. */
  invoiceNote?: string;
  invoicePaymentMethod?: PaymentMethod;
  /** Whether the invoicing provider e-mails the invoice itself once it is paid. */
  sendInvoiceEmail: boolean;
  /** How many times a refund is tried when the provider cannot be reached, before a person is asked. */
  refundAttempts: number;
}

/** Proposed values; the label, the tag and the switch are the owner's to decide. */
export const DEFAULT_CHECKOUT_SETTINGS: Pick<CheckoutSettings, 'acceptTestPayments' | 'paymentLabel' | 'invoiceTag' | 'sendInvoiceEmail' | 'refundAttempts'> = {
  acceptTestPayments: false,
  paymentLabel: 'G.A.W.Studio',
  invoiceTag: 'gawstudio',
  sendInvoiceEmail: true,
  refundAttempts: 3,
};

/** Everything the use cases reach outside for. Nothing here reads a clock, an environment or the network itself. */
export interface CheckoutDeps {
  store: CheckoutStore;
  payments: PaymentProvider;
  invoicing: InvoicingProvider;
  auth: AuthStore;
  /** What prices are made from, read for this call. */
  catalogue: Catalogue;
  /** The catalogue read afresh: a discount the first one had may be gone by the time the order is stored. */
  readCatalogue: () => Promise<Catalogue>;
  settings: CheckoutSettings;
  /** Epoch milliseconds. Read once per call, and again for every claim (`Checkout.workClaim`): those measure how long a call takes. */
  now: () => number;
  /** The booking settings, the shared calendar and the technicians, read fresh (see `BookingContext`). */
  booking: () => Promise<BookingContext>;
  /** Where the provider sends the customer back to. */
  returnUrls: (orderId: string, language: Language) => ReturnUrls;
  /**
   * How many units of the invoicing account's currency one unit of `currency` is worth on a day, as a decimal
   * string; `undefined` when the document needs none. Without this, an invoice in a foreign currency fails at
   * the provider and stays to be retried.
   */
  exchangeRate?: (currency: Currency, on: string) => Promise<string | undefined>;
}

export interface Problem {
  /** `invalid-…` for the request's own fields, a quote's error code for the cart. */
  code: string;
  /** Where in the request: `customer.email`, `tracks[1].addOns[0]`. */
  path: string;
}

export type StartResult =
  | { ok: true; orderId: string; redirectUrl: string; /** The order existed and its payment page is returned again. */ resumed: boolean; effects: Effect[] }
  | { ok: false; error: 'invalid'; problems: Problem[] }
  /** The slot cannot be held (any more). */
  | { ok: false; error: 'unavailable'; reason: Refusal }
  /** The order costs more than the customer was shown. Nothing is stored: show them `quote` and let them send it again. */
  | { ok: false; error: 'price-changed'; quote: Quote }
  /** The id belongs to another cart. */
  | { ok: false; error: 'order-exists' }
  /**
   * The order is past paying (paid, cancelled …): send the customer to the order instead. `state` is still
   * `awaiting-payment` for the one order that was paid and lost its slot, while its refund is not through.
   */
  | { ok: false; error: 'not-awaiting-payment'; state: OrderState }
  /** The provider did not open a payment. The order stays, so sending the form again tries again. */
  | { ok: false; error: 'payment-unavailable'; retryable: boolean }
  /** Another request is working on this order right now. */
  | { ok: false; error: 'busy' };

export type NotificationResult =
  | {
      ok: true;
      /** Answer the provider with this: the event is stored, and what is left is ours to retry. */
      acknowledge: NotificationAck;
      orderId?: string;
      /** `wrong-mode`: the provider's notification about a payment of the other mode (test or real), ignored. */
      outcome: PaymentOutcome | 'unknown-order' | 'wrong-mode';
      state?: OrderState;
      /** Work is left for the next notification or sweep (an invoice that failed, a refund to retry). */
      unfinished: boolean;
      effects: Effect[];
    }
  /** Do not acknowledge: answer with `status`, and the provider sends the notification again. The effects are to be sent all the same. */
  | { ok: false; error: 'unauthenticated' | 'malformed' | 'provider-unavailable' | 'busy'; status: number; effects: Effect[] }
  /** Something broke on the way (`detail`, for the log). The effects of the steps before it come only this once. */
  | { ok: false; error: 'failed'; status: number; detail: string; effects: Effect[] };

export interface Unsettled {
  orderId: string;
  /** What is stuck: the invoice chain or the confirmation of a paid order, or a refund. */
  what: 'settlement' | 'refund';
  /** `manual` for a refund a person must make. */
  state: 'pending' | 'manual';
  error?: string;
}

export interface SweepResult {
  /** The holds that ran out and were cleared. */
  expiredHolds: string[];
  /** The orders cancelled: their hold ran out unpaid, their payment ended unpaid, or none was ever opened. */
  cancelled: string[];
  /** Paid orders with work still left after this sweep, and refunds not made. */
  unsettled: Unsettled[];
  /** Orders sitting in a state past its deadline, the longest overdue first: for the admin. */
  overdue: Order[];
  /** Orders left alone because another request was working on them. */
  skipped: string[];
  /** Orders whose work broke off with an error, for the log: the next sweep tries them again. */
  failed: { orderId: string; error: string }[];
  effects: Effect[];
}
