jest.mock('../lib/integration', () => {
  const actual = jest.requireActual('../lib/integration');
  return { ...actual, get: jest.fn() };
});
let integration;

const NODES = [
  { role: 'repeater', public_key: 'B542392B' + 'aa'.repeat(28), name: 'Peak', lat: 47.66, lon: -117.42 },
  { role: 'companion', public_key: 'A1B2C3D4' + '00'.repeat(28), name: 'T-Deck', lat: 47.6, lon: -117.4 },
];

function load(settings) {
  jest.resetModules();
  integration = require('../lib/integration');
  integration.get.mockImplementation(async () => integration.withDefaults(settings));
  return require('../lib/corescope_repeaters');
}

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => NODES }));
});
afterEach(() => { delete global.fetch; });

test('fetches from the configured URL, links with publicUrl, caches', async () => {
  const c = load({ corescope: { url: 'http://cs:3000', publicUrl: 'https://scope.x.org' } });
  const r = await c.getRepeaters();
  expect(global.fetch.mock.calls[0][0]).toBe('http://cs:3000/api/nodes?limit=10000');
  expect(r.source).toBe('https://scope.x.org');
  expect(r.repeaters.map(x => x.n)).toEqual(['Peak']);
  expect((await c.nodesForPrefix('a1b2c3d4'))[0].name).toBe('T-Deck');
  expect(global.fetch).toHaveBeenCalledTimes(1);
  const st = await c.refresh();
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(st).toMatchObject({ url: 'http://cs:3000', nodes: 2, repeaters: 1, lastError: null });
});

test('a changed URL fetches again', async () => {
  const c = load(null);
  await c.getRepeaters();
  integration.get.mockImplementation(async () => integration.withDefaults({ corescope: { url: 'https://other.org' } }));
  await c.getRepeaters();
  expect(global.fetch.mock.calls.map(a => a[0])).toEqual([
    `${integration.ENV_URL}/api/nodes?limit=10000`, 'https://other.org/api/nodes?limit=10000']);
});

test('turned off: never fetches, names are empty, the list rejects', async () => {
  const c = load({ corescope: { enabled: false } });
  await expect(c.getRepeaters()).rejects.toBeInstanceOf(c.IntegrationOff);
  expect(await c.nodesForPrefix('A1B2C3D4')).toEqual([]);
  expect((await c.refresh()).lastError).toBeNull();
  expect(global.fetch).not.toHaveBeenCalled();
});

test('a failed fetch is reported, and the old copy is kept', async () => {
  const c = load(null);
  await c.getRepeaters();
  global.fetch.mockImplementation(async () => ({ ok: false, status: 503 }));
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const st = await c.refresh();
  spy.mockRestore();
  expect(st.lastError).toBe('CoreScope answered HTTP 503');
  expect(st.lastOkAt).not.toBeNull();
  expect((await c.getRepeaters()).repeaters.length).toBe(1);
});
