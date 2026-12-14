'use strict';

const { makeWatch } = require('../lib/corescope_watch');
const ntfy = require('../lib/ntfy');

const URL = 'https://scope.example.org';
const MIN = 60 * 1000;

function setup() {
  let t = Date.parse('2026-12-14T10:00:00Z');
  const sent = [];
  const st = { url: URL, lastOkAt: null, lastErrorAt: null, lastError: null, nodes: 0, cachedAt: null };
  const settings = { corescope: { enabled: true, url: URL } };
  const iso = () => new Date(t).toISOString();
  const env = {
    advance: m => { t += m * MIN; },
    ok: () => Object.assign(st, { url: settings.corescope.url, lastOkAt: iso(), nodes: 1500, cachedAt: iso() }),
    fail: msg => Object.assign(st, { url: settings.corescope.url, lastErrorAt: iso(), lastError: msg }),
    settings, sent,
  };
  env.w = makeWatch({
    getSettings: async () => settings,
    ensureFresh: async () => {},
    getStatus: () => ({ ...st }),
    send: async m => { sent.push(m); return true; },
    now: () => t,
    holdMs: 15 * MIN,
  });
  return env;
}

describe('CoreScope outage watch', () => {
  test('a short outage sends nothing', async () => {
    const e = setup();
    e.ok(); await e.w.tick();
    e.advance(5); e.fail('HTTP 502'); await e.w.tick();
    e.advance(5); e.fail('HTTP 502'); await e.w.tick();
    e.advance(5); e.ok(); await e.w.tick();
    expect(e.sent).toEqual([]);
  });

  test('15 min of failures alerts once, then resolves once', async () => {
    const e = setup();
    e.ok(); await e.w.tick();
    e.advance(5); e.fail('no answer in 15 s'); await e.w.tick();
    for (let i = 0; i < 5; i++) { e.advance(5); e.fail('no answer in 15 s'); await e.w.tick(); }
    expect(e.sent).toHaveLength(1);
    expect(e.sent[0].level).toBe('warning');
    expect(e.sent[0].title).toMatch(/can't reach CoreScope/);
    expect(e.sent[0].message).toMatch(/no answer in 15 s/);
    expect(e.sent[0].message).toMatch(/repeater positions from 2026-12-14T10:00/);
    e.advance(5); e.ok(); await e.w.tick();
    e.advance(5); await e.w.tick();
    expect(e.sent).toHaveLength(2);
    expect(e.sent[1].level).toBe('resolved');
    expect(e.sent[1].message).toMatch(/after 30 min/);
  });

  test('down from the start (no copy) still alerts', async () => {
    const e = setup();
    e.fail('HTTP 500'); await e.w.tick();
    e.advance(15); e.fail('HTTP 500'); await e.w.tick();
    expect(e.sent).toHaveLength(1);
    expect(e.sent[0].message).toMatch(/no repeater positions/);
  });

  test('turning the integration off ends an outage', async () => {
    const e = setup();
    e.fail('HTTP 500'); await e.w.tick();
    e.advance(20); e.fail('HTTP 500'); await e.w.tick();
    e.settings.corescope.enabled = false;
    e.advance(5); await e.w.tick();
    expect(e.sent.map(m => m.level)).toEqual(['warning', 'resolved']);
    expect(e.sent[1].message).toMatch(/turned off/);
    e.advance(30); await e.w.tick();
    expect(e.sent).toHaveLength(2);
  });

  test('off and quiet without an alert never sends', async () => {
    const e = setup();
    e.settings.corescope.enabled = false;
    e.fail('x'); await e.w.tick();
    e.advance(60); await e.w.tick();
    expect(e.sent).toEqual([]);
  });
});

describe('ntfy sender', () => {
  test('off without a password', async () => {
    const fetchFn = jest.fn();
    expect(await ntfy.send({ title: 't', message: 'm' }, { env: {}, fetchFn })).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('posts JSON with basic auth to the mesh topic', async () => {
    const fetchFn = jest.fn(async () => ({ ok: true }));
    const ok = await ntfy.send({ title: 'Wardrive · x', message: 'm', level: 'resolved' },
      { env: { NTFY_PASSWORD: 'pw' }, fetchFn });
    expect(ok).toBe(true);
    const [url, opts] = fetchFn.mock.calls[0];
    expect(url).toBe('https://ntfy.lcnb.cc/');
    expect(opts.headers.Authorization).toBe('Basic ' + Buffer.from('wardrive:pw').toString('base64'));
    const body = JSON.parse(opts.body);
    expect(body).toMatchObject({ topic: 'mesh-network', priority: 2, tags: ['satellite_antenna', 'white_check_mark'] });
    expect(body.icon).toMatch(/mesh\.png$/);
  });

  test('never throws when ntfy fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const fetchFn = jest.fn(async () => { throw new Error('ECONNREFUSED'); });
    expect(await ntfy.send({ title: 't', message: 'm' }, { env: { NTFY_PASSWORD: 'pw' }, fetchFn })).toBe(false);
    const fetch500 = jest.fn(async () => ({ ok: false, status: 403 }));
    expect(await ntfy.send({ title: 't', message: 'm' }, { env: { NTFY_PASSWORD: 'pw' }, fetchFn: fetch500 })).toBe(false);
    spy.mockRestore();
  });
});
