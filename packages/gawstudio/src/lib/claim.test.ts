import { describe, expect, test } from 'bun:test';

import { accent, claimLength } from './claim.ts';

describe('a claim', () => {
  test('its last line has the accent colour', () => {
    expect(accent('Make it<br>happen...')).toBe('Make it<br><em>happen...</em>');
    expect(accent('Not found...')).toBe('<em>Not found...</em>');
  });

  test('its size is set by the longest line, or by the longest word of a line that wraps', () => {
    expect(claimLength('At<br>your<br>service...')).toBe('service...'.length);
    expect(claimLength('Give it<br>balls...')).toBe('balls...'.length);
    expect(claimLength('Not found...')).toBe('Not found...'.length);
    expect(claimLength('Etwas ist schiefgelaufen...')).toBe('schiefgelaufen...'.length);
  });
});
