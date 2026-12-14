jest.mock('../lib/db', () => ({ query: jest.fn() }));
const db = require('../lib/db');
const integration = require('../lib/integration');
const { withDefaults, validate, linkBase, applyCors, DEFAULTS } = integration;

describe('withDefaults', () => {
  test('nothing stored: the defaults, as a copy', () => {
    const a = withDefaults(null);
    expect(a).toEqual(JSON.parse(JSON.stringify(DEFAULTS)));
    a.sharing.allowedOrigins.push('https://x.org');
    expect(withDefaults(null).sharing.allowedOrigins).toEqual([]);
  });
  test('valid overrides win, invalid and unknown ones are dropped', () => {
    const e = withDefaults({
      corescope: { enabled: false, url: 'javascript:alert(1)', mapRepeaters: 'no', extra: 1 },
      sharing: { radioDrives: false, allowedOrigins: ['https://scope.inwmesh.org/'] },
      bogus: {},
    });
    expect(e.corescope.enabled).toBe(false);
    expect(e.corescope.url).toBe(DEFAULTS.corescope.url);
    expect(e.corescope.mapRepeaters).toBe(true);
    expect(e.corescope.extra).toBeUndefined();
    expect(e.sharing.radioDrives).toBe(false);
    expect(e.sharing.allowedOrigins).toEqual(['https://scope.inwmesh.org']);
    expect(e.bogus).toBeUndefined();
  });
});

describe('validate', () => {
  test('accepts good values and tidies URLs', () => {
    const { value, error } = validate({
      corescope: { url: ' http://corescope-prod:3000/ ', publicUrl: '' },
      sharing: { allowedOrigins: ['https://a.org', 'https://a.org', 'http://b.org:8080'] },
    });
    expect(error).toBeUndefined();
    expect(value.corescope).toEqual({ url: 'http://corescope-prod:3000', publicUrl: '' });
    expect(value.sharing.allowedOrigins).toEqual(['https://a.org', 'http://b.org:8080']);
  });
  test.each([
    [null, 'settings object required'],
    [[], 'settings object required'],
    [{ nope: {} }, 'unknown section'],
    [{ corescope: [] }, 'must be an object'],
    [{ corescope: { colour: 1 } }, 'unknown setting'],
    [{ corescope: { enabled: 'yes' } }, 'true or false'],
    [{ corescope: { url: 'ftp://x.org' } }, 'http(s) URL'],
    [{ corescope: { url: 'https://user:pw@x.org' } }, 'http(s) URL'],
    [{ corescope: { url: 'https://x.org/?a=1' } }, 'http(s) URL'],
    [{ corescope: { url: '' } }, 'http(s) URL'],
    [{ sharing: { allowedOrigins: ['*'] } }, 'scheme://host'],
    [{ sharing: { allowedOrigins: ['https://x.org/path'] } }, 'scheme://host'],
    [{ sharing: { allowedOrigins: Array.from({ length: 21 }, (_, i) => `https://s${i}.org`) } }, 'up to 20'],
  ])('refuses %j', (input, msg) => {
    expect(validate(input).error).toContain(msg);
  });
});

test('linkBase: publicUrl when set, else url', () => {
  expect(linkBase(withDefaults({ corescope: { url: 'http://cs:3000' } }))).toBe('http://cs:3000');
  expect(linkBase(withDefaults({ corescope: { url: 'http://cs:3000', publicUrl: 'https://scope.x.org' } }))).toBe('https://scope.x.org');
});

describe('get / set', () => {
  test('reads the row once, then serves the cache; set replaces it', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ value: { sharing: { radioDrives: false } } }] });
    expect((await integration.get()).sharing.radioDrives).toBe(false);
    expect((await integration.get()).sharing.radioDrives).toBe(false);
    expect(db.query).toHaveBeenCalledTimes(1);
    integration.set(null);
    expect((await integration.get()).sharing.radioDrives).toBe(true);
    expect(db.query).toHaveBeenCalledTimes(1);
  });
});

describe('applyCors', () => {
  function fake(origin) {
    const headers = { 'access-control-allow-origin': '*' };
    const req = { get: h => (h === 'Origin' ? origin : undefined) };
    const res = {
      headers,
      vary: jest.fn(),
      set: (k, v) => { headers[k.toLowerCase()] = v; },
      removeHeader: k => { delete headers[k.toLowerCase()]; },
    };
    return { req, res };
  }
  test('empty list: left as "*"', () => {
    const { req, res } = fake('https://evil.example');
    applyCors(req, res, { allowedOrigins: [] });
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });
  test('listed site gets its own origin, others none', () => {
    const list = { allowedOrigins: ['https://scope.inwmesh.org'] };
    let f = fake('https://scope.inwmesh.org');
    applyCors(f.req, f.res, list);
    expect(f.res.headers['access-control-allow-origin']).toBe('https://scope.inwmesh.org');
    expect(f.res.vary).toHaveBeenCalledWith('Origin');
    f = fake('https://evil.example');
    applyCors(f.req, f.res, list);
    expect(f.res.headers['access-control-allow-origin']).toBeUndefined();
    f = fake(undefined);
    applyCors(f.req, f.res, list);
    expect(f.res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
