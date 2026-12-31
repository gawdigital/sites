// A page's claim, the headline over its right column. Nothing here pulls in a stylesheet, so the tests can load it.

/** A heading with its last line in the accent colour, as the design sets its claims: `Make it<br>happen...`. */
export const accent = (html: string) => html.replace(/^(.*<br>)?(.*)$/s, '$1<em>$2</em>');

/** Above this many letters a line is left to wrap between its words. */
const LONGEST_LINE = 13;

/** The longest line among the claims of the pages in the menu: all of them are set as large as it can be. */
const CLAIM = 12;

/**
 * How many letters the claim's column has to hold in a row: its longest line, or the longest word of a line that
 * wraps anyway. The stylesheet takes the heading's size from it (`--n`): the same 80 px (50 px
 * on a phone) for every page in the menu, less where a longer word, an error's, would run out of the column.
 */
export const claimLength = (html: string): number =>
  Math.max(CLAIM, ...html.split('<br>').flatMap((line) => (line.length > LONGEST_LINE ? line.split(' ') : [line])).map((s) => s.length));
