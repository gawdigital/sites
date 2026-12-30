// The legal pages' sections, in reading order: the left column's, then the right one's. Each is a card with a heading
// and that many paragraphs. Nothing here pulls in a stylesheet, so the tests can load it.
export type LegalPage = 'terms' | 'privacy';

/** A section's name in the translation file, and how many paragraphs it has. */
export type Section = readonly [id: string, paragraphs: number];

export const LEGAL: Record<LegalPage, readonly [left: readonly Section[], right: readonly Section[]]> = {
  terms: [
    [['provider', 3], ['scope', 2], ['order', 2], ['price', 3], ['discount', 2], ['recording', 4], ['online', 3], ['files', 1]],
    [['withdrawal', 6], ['form', 4], ['complaint', 3], ['dispute', 1], ['privacy', 1]],
  ],
  privacy: [
    [['controller', 2], ['visit', 2], ['contact', 3], ['order', 4], ['basis', 4]],
    [['recipients', 5], ['storage', 6], ['retention', 5], ['rights', 4], ['changes', 1]],
  ],
};
