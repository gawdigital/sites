// Persistence for G.A.W.Studio on Cloudflare D1 (issue #29): the schema (`migrations/`), the accounts' store and
// the repositories that load and save the other modules' own records. Each class takes anything shaped like a D1
// database (`D1Like`), which the `D1Database` binding is. So far routes use the catalogue, the recording prices and the
// discounts only: the order pages and the offer read them and the admin writes them.
//
// The migrations live beside this file; the D1 binding in `wrangler.jsonc` points here (`migrations_dir`).
export { changesOf, isoOf, MAX_BOUND_PARAMETERS, msOf, rowsOf } from './d1.ts';
export type { D1Like, D1ResultLike, D1Row, D1StatementLike, D1Value } from './d1.ts';
export { D1AuthStore } from './auth-store.ts';
export type { Purged } from './auth-store.ts';
export { OrderRepository } from './orders.ts';
export type { Anonymised, StoredOrder } from './orders.ts';
export { PaymentRepository } from './payments.ts';
export type { OwedEffect } from './payments.ts';
export { InvoiceRepository } from './invoices.ts';
export { BookingRepository } from './booking.ts';
export type { LoadedBooking } from './booking.ts';
export { BLOCKABLE, BlockingRepository, MAX_BLOCKING } from './blocking.ts';
export type { Blockable, BlockingCalendar, BlockingUpdate } from './blocking.ts';
export { TOUR_KEPT, TOUR_STATUSES, TourRepository } from './tours.ts';
export type { Decision, Tour, TourStatus } from './tours.ts';
export { UploadRepository } from './uploads.ts';
export { CatalogueRepository, detailProblems, MAX_POSITION, NAME_LENGTH, TECHNICIAN_ID } from './catalogue.ts';
export type { AddResult, PriceEntry, SwitchResult, TechnicianDetails, TechnicianProblem, TechnicianRecord, UpdateResult } from './catalogue.ts';
export { RecordingRepository } from './recording.ts';
export type { DepositEntry, RecordingEntry, RecordingProblem, RecordingUpdate } from './recording.ts';
export { CODE_LENGTH, DISCOUNT_NAME_LENGTH, discountProblems, DiscountRepository, normaliseCode } from './discounts.ts';
export type { DiscountDetails, DiscountField, DiscountProblem, DiscountRecord } from './discounts.ts';
export { D1CheckoutStore } from './checkout-store.ts';
