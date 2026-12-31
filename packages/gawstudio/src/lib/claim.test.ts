import { describe, expect, test } from 'bun:test';

import { accent, claimLength } from './claim.ts';

describe('a claim', () => {
  test('its last line has the accent colour', () => {
    expect(accent('Make it<br>happen...')).toBe('Make it<br><em>happen...</em>');
    expect(accent('Not found...')).toBe('<em>Not found...</em>');
  });

  test('its size is set by the longest line, or by the longest word of a line that wraps', () => {
    expect(claimLength('Něco se<br>nenalezeno...')).toBe('nenalezeno...'.length);
    expect(claimLength('Etwas ist schiefgelaufen...')).toBe('schiefgelaufen...'.length);
  });

  test('is of one size on every page of the menu, in every language', async () => {
    for (const page of ['home', 'recording', 'mix', 'mastering', 'contact'])
      for (const locale of ['en', 'de', 'cs']) {
        const { claim } = (await import(`./translations/${page}/${locale}.json`)).default;
        expect({ page, locale, length: claimLength(claim) }).toEqual({ page, locale, length: 12 });
      }
  });
});
