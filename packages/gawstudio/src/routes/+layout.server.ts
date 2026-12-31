// The same line as in `+layout.ts`, as the library asks for it: only here can it read `Accept-Language`, which is the
// admin's language. Every other page's is in its address.
export { load } from '#lib/translations/index.ts';
