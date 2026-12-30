import { expect, test } from 'bun:test';

import { FIELDS, script } from './scripts.ts';

/** One required field, as strict as a browser: `checkValidity` tells the field's own listeners when it is not valid. */
function field() {
  const listeners: Record<string, (() => void)[]> = {};
  const classes = new Set<string>();
  const status = { textContent: '' };
  const input = {
    value: '',
    valid: true,
    get validity() {
      return { valid: this.valid };
    },
    checkValidity() {
      if (!this.valid) fire('invalid');
      return this.valid;
    },
    getAttribute: () => null,
    addEventListener: (name: string, listener: () => void) => void (listeners[name] ??= []).push(listener),
  };
  const fire = (name: string) => listeners[name]?.forEach((listener) => listener());
  const box = {
    querySelector: (selector: string) => (selector === '.sr' ? status : input),
    classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)) },
  };
  const form = { addEventListener: () => {} };
  const source = script(FIELDS, { FILLED: 'filled', INVALID: 'not valid', EMPTY: 'empty' }).replace(/^<script[^>]*>|<\/script>$/g, '');
  new Function('document', source)({ activeElement: null, getElementById: () => ({ querySelector: () => form, querySelectorAll: () => [box] }) });
  return { input, fire, status, classes };
}

test('a value that is not valid is marked, without asking the field again and again', () => {
  const { input, fire, status, classes } = field();
  Object.assign(input, { value: 'name@', valid: false });
  fire('input');
  expect(status.textContent).toBe('not valid');
  expect([...classes]).toEqual(['is-bad']);
  Object.assign(input, { value: 'name@example.com', valid: true });
  fire('input');
  expect(status.textContent).toBe('filled');
  expect([...classes]).toEqual(['is-ok']);
});
