// Every page ships without client-side rendering: the design's interactivity is a handful of small inline scripts.
// They are prerendered too, but for those that show what is in the database: the order and booking pages, the offer and the admin opt out.
export const prerender = true;
export const csr = false;

export { load } from '#lib/translations/index.ts';
