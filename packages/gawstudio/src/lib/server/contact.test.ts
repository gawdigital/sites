import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { FORM_STATES } from '@gaw/contact/states.ts';
import { LOCALES } from '@gaw/i18n/locale.ts';

import { TOPICS } from '#lib/topics.ts';

import { compose, readSubmission } from './contact.ts';

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};

const valid = {
  email: 'visitor@example.com',
  topic: 'mix',
  message: 'We have an EP to mix.',
  locale: 'cs',
  source: 'contact',
  'cf-turnstile-response': 'token',
};

describe('readSubmission', () => {
  test('accepts a complete form', () => {
    expect(readSubmission(form(valid))).toEqual({
      email: 'visitor@example.com',
      topic: 'mix',
      message: 'We have an EP to mix.',
      locale: 'cs',
      source: 'contact',
      token: 'token',
    });
  });

  test('refuses a missing or unknown topic', () => {
    const { topic: _, ...rest } = valid;
    expect(readSubmission(form(rest))).toBeUndefined();
    expect(readSubmission(form({ ...valid, topic: 'toString' }))).toBeUndefined();
  });

  test('refuses a malformed address and an empty message', () => {
    expect(readSubmission(form({ ...valid, email: 'no-at-sign.example.com' }))).toBeUndefined();
    expect(readSubmission(form({ ...valid, email: 'visitor@example.com\nBcc: other@example.com' }))).toBeUndefined();
    expect(readSubmission(form({ ...valid, message: ' ' }))).toBeUndefined();
  });
});

describe('compose', () => {
  test('the topic goes into the subject', () => {
    for (const topic of Object.keys(TOPICS) as (keyof typeof TOPICS)[]) {
      const mail = compose(readSubmission(form({ ...valid, topic }))!);
      expect(mail.subject).toBe(`[gawstudio.cz] ${TOPICS[topic]}`);
    }
  });

  test('the message names its sender, topic and page, and replies go to the sender', () => {
    const mail = compose(readSubmission(form(valid))!);
    expect(mail.replyTo).toBe('visitor@example.com');
    expect(mail.text).toBe(
      'From: visitor@example.com\nTopic: Mix\nPage: /cs/contact (cs)\n\nWe have an EP to mix.\n',
    );
  });
});

// The route itself, on fakes of all it reaches: the Worker's bindings and secrets, Turnstile, the SMTP client.
const env: { SEND_EMAIL?: unknown; CONTACT_LIMITER?: unknown } = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));
const NAMES = ['TURNSTILE_SECRET_KEY', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_TO'] as const;
const ALL = Object.fromEntries(NAMES.map((name) => [name, `test-${name}`]));
/** Sets the secrets: mocking a module again changes what those who imported it see. */
const secrets = (values: Record<string, string>) =>
  void mock.module('$app/env/private', () => ({ ACCESS_TEAM_DOMAIN: undefined, ACCESS_AUD: undefined, ...Object.fromEntries(NAMES.map((name) => [name, values[name]])) }));
secrets({});
const smtp = mock(async (_account: unknown, _mail: { subject: string; to: string; reply: string }) => {});
mock.module('worker-mailer', () => ({ WorkerMailer: { send: smtp } }));
const { deliver } = await import('@gaw/contact/endpoint.ts');
const route = await import('../../routes/api/contact/+server.ts');

let human = true;
const network = spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
  if (!url.startsWith('https://challenges.cloudflare.com/')) throw new Error(`unexpected request to ${url}`);
  return Response.json({ success: human });
}) as never);
const failures = spyOn(console, 'error').mockImplementation(() => {});
afterAll(() => {
  network.mockRestore();
  failures.mockRestore();
});

describe('POST /api/contact', () => {
  beforeEach(() => {
    secrets(ALL);
    human = true;
    smtp.mockClear();
    network.mockClear();
    delete env.SEND_EMAIL;
    delete env.CONTACT_LIMITER;
  });
  const post = async (fields: Record<string, string> = valid, headers: Record<string, string> = {}) =>
    route.POST({ request: new Request('https://gawstudio.cz/api/contact', { method: 'POST', headers, body: form(fields) }) } as never);
  const outcome = async (fields?: Record<string, string>) => (await post(fields)).headers.get('location');
  const without = (...names: string[]) => secrets(Object.fromEntries(Object.entries(ALL).filter(([name]) => !names.includes(name))));

  test('with everything set the message goes to the studio, once', async () => {
    expect(await outcome()).toBe('/cs/contact/sent#contact');
    expect(smtp).toHaveBeenCalledTimes(1);
    expect(smtp.mock.calls[0]![1]).toMatchObject({ to: ALL.MAIL_TO, reply: valid.email, subject: '[gawstudio.cz] Mix' });
  });

  test('a server is asked to report a mail that did not arrive only when a visitor typed its address', async () => {
    const mail = { subject: 'S', text: 'T', replyTo: 'studio@example.com' };
    await deliver(mail, ALL, {});
    await deliver({ ...mail, to: 'visitor@example.com' }, ALL, {});
    expect(smtp.mock.calls.map(([, sent]) => (sent as { dsnOverride?: unknown }).dsnOverride)).toEqual([undefined, { NOTIFY: { FAILURE: true } }]);
  });

  test('a script gets JSON instead of a redirect', async () => {
    const res = await post(valid, { accept: 'application/json' });
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
  });

  test('without the Turnstile secret nothing is sent, and the visitor is told so', async () => {
    without('TURNSTILE_SECRET_KEY');
    expect(await outcome()).toBe('/cs/contact/verification#contact');
    expect(network).not.toHaveBeenCalled();
    expect(smtp).not.toHaveBeenCalled();
  });

  for (const name of NAMES.slice(1)) {
    test(`without ${name} the visitor is told that it failed`, async () => {
      without(name);
      expect(await outcome()).toBe('/cs/contact/failed#contact');
      expect(smtp).not.toHaveBeenCalled();
      const res = await post(valid, { accept: 'application/json' });
      expect([res.status, await res.json()]).toEqual([502, { ok: false, error: 'failed' }]);
    });
  }

  test('a mail server that refuses the message is a failure too', async () => {
    smtp.mockImplementationOnce(async () => {
      throw new Error('refused');
    });
    expect(await outcome()).toBe('/cs/contact/failed#contact');
  });

  test('a robot, a missing topic and a visitor over the limit are turned away', async () => {
    human = false;
    expect(await outcome()).toBe('/cs/contact/verification#contact');
    expect(await outcome({ ...valid, topic: '' })).toBe('/cs/contact/invalid#contact');
    env.CONTACT_LIMITER = { limit: async () => ({ success: false }) };
    expect(await outcome({ ...valid, locale: 'en' })).toBe('/contact/rate#contact');
    expect(smtp).not.toHaveBeenCalled();
  });

  test('a visit goes to the form', () => {
    expect(route.GET().headers.get('location')).toBe('/contact');
  });
});

describe('the configuration', () => {
  test('Turnstile’s test key, which lets everybody through, is the previews’ alone', async () => {
    const TEST = '1x0000000000000000000000000000000AA';
    const config = Bun.JSONC.parse(await Bun.file(new URL('../../../wrangler.jsonc', import.meta.url)).text()) as {
      vars: object;
      previews: { vars?: { TURNSTILE_SECRET_KEY?: string } };
    };
    // Any other value would be a real secret in the repository; none switches the previews' mail off.
    expect([TEST, undefined]).toContain(config.previews.vars?.TURNSTILE_SECRET_KEY);
    expect(JSON.stringify({ ...config, previews: undefined })).not.toContain(TEST);
  });
});

describe('the page', () => {
  test('has its words for every outcome and topic, and sends nobody to the group’s form', async () => {
    for (const locale of LOCALES) {
      const contact = (await import(`../translations/contact/${locale}.json`)).default;
      const { common } = (await import(`../translations/${locale}.json`)).default;
      for (const state of FORM_STATES) expect(contact[state === 'sent' ? 'thank_you' : state]).toBeTruthy();
      for (const topic of Object.keys(TOPICS)) expect(topic === 'other' ? contact.other : common[topic]).toBeTruthy();
      expect(JSON.stringify(contact)).not.toMatch(/gawgroup|G\.A\.W\.Group/i);
    }
    for (const file of ['../pages/Contact.svelte', '../ContactForm.svelte'])
      expect(await Bun.file(new URL(file, import.meta.url)).text()).not.toMatch(/GROUP\b|gawgroup/);
  });
});
