'use strict';

// Settings for the CoreScope integration, changed on the admin page's Integrations tab
// and kept in server_config under 'integration'. Two directions:
//   corescope  what this server takes from CoreScope: its node list (GET /api/nodes,
//              public) for the map's repeater lines and focus view, and the radio
//              names on the leaderboard.
//   sharing    what this server offers CoreScope's node pages: a linked radio's drives
//              (GET /api/radios/:key) and a repeater's coverage
//              (GET /api/repeaters/:key/coverage).
// No API key passes either way. Everything involved is public data, and CoreScope's
// calls come from visitors' browsers, where a key could not be kept secret. The
// sharing switches and the allowed-sites list are the controls instead.
//
// Like lib/app_config.js, every field is checked on write and on read: anything
// invalid falls back to the default, so a bad row can't break the map.

const db = require('./db');

const ENV_URL = (process.env.CORESCOPE_URL || 'https://scope.inwmesh.org').replace(/\/+$/, '');

const DEFAULTS = Object.freeze({
  corescope: Object.freeze({
    enabled: true,            // off: never contact CoreScope at all
    url: ENV_URL,             // where this server fetches /api/nodes
    publicUrl: '',            // CoreScope for links in pages; '' = same as url
    mapRepeaters: true,       // the map's repeater lines and repeater focus view
    leaderboardRadios: true,  // radio names and CoreScope links on the leaderboard
  }),
  sharing: Object.freeze({
    radioDrives: true,        // GET /api/radios/:key
    repeaterCoverage: true,   // GET /api/repeaters/:key/coverage
    scopes: true,             // GET /api/scopes — field-observed repeater scope lists (INWW-66)
    allowedOrigins: Object.freeze([]),   // sites whose pages may read those two; [] = any
  }),
});

const MAX_ORIGINS = 20;
const URL_RE = /^https?:\/\/[a-zA-Z0-9.-]+(:[0-9]{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/;
const ORIGIN_RE = /^https?:\/\/[a-zA-Z0-9.-]+(:[0-9]{1,5})?$/;

const FIELDS = {
  corescope: {
    enabled: 'bool', url: 'url', publicUrl: 'url-or-empty', mapRepeaters: 'bool', leaderboardRadios: 'bool',
  },
  sharing: { radioDrives: 'bool', repeaterCoverage: 'bool', scopes: 'bool', allowedOrigins: 'origins' },
};

const DESCRIBE = {
  bool: 'true or false',
  url: 'an http(s) URL with no query, e.g. https://scope.example.org',
  'url-or-empty': 'an http(s) URL with no query, or empty',
  origins: `a list of up to ${MAX_ORIGINS} sites as scheme://host[:port], no path`,
};

function coerce(type, v) {
  switch (type) {
    case 'bool':
      return typeof v === 'boolean' ? v : undefined;
    case 'url':
      return typeof v === 'string' && v.length <= 200 && URL_RE.test(v.trim()) ? v.trim().replace(/\/+$/, '') : undefined;
    case 'url-or-empty':
      if (v === '' || v === null) return '';
      return coerce('url', v);
    case 'origins': {
      if (!Array.isArray(v) || v.length > MAX_ORIGINS) return undefined;
      const out = [];
      for (const o of v) {
        if (typeof o !== 'string') return undefined;
        const t = o.trim().replace(/\/+$/, '');
        if (!ORIGIN_RE.test(t)) return undefined;
        if (!out.includes(t)) out.push(t);
      }
      return out;
    }
    default:
      return undefined;
  }
}

// The stored overrides merged over the defaults, invalid fields dropped. Always complete.
function withDefaults(stored) {
  const out = {};
  for (const [section, defaults] of Object.entries(DEFAULTS)) {
    out[section] = JSON.parse(JSON.stringify(defaults));   // a copy that callers may change
    const given = stored && typeof stored === 'object' ? stored[section] : null;
    if (!given || typeof given !== 'object') continue;
    for (const [key, v] of Object.entries(given)) {
      const type = FIELDS[section][key];
      if (!type) continue;
      const ok = coerce(type, v);
      if (ok !== undefined) out[section][key] = ok;
    }
  }
  return out;
}

// Check a proposed config: { value } or { error } naming the first bad field.
function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'settings object required' };
  const out = {};
  for (const [section, given] of Object.entries(input)) {
    if (!FIELDS[section]) return { error: `unknown section "${section}"` };
    if (!given || typeof given !== 'object' || Array.isArray(given)) return { error: `"${section}" must be an object` };
    out[section] = {};
    for (const [key, v] of Object.entries(given)) {
      const type = FIELDS[section][key];
      if (!type) return { error: `unknown setting "${section}.${key}"` };
      const ok = coerce(type, v);
      if (ok === undefined) return { error: `"${section}.${key}" must be ${DESCRIBE[type]}` };
      out[section][key] = ok;
    }
  }
  return { value: out };
}

// CoreScope's address for links shown to people.
function linkBase(s) {
  return s.corescope.publicUrl || s.corescope.url;
}

// ── Cached read ──────────────────────────────────────────────────────────────

const TTL_MS = 30 * 1000;
let cached = null;   // { at, value }

async function get() {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  let value;
  try {
    const r = await db.query("SELECT value FROM server_config WHERE key = 'integration'");
    value = withDefaults(r.rows[0]?.value ?? null);
  } catch (err) {
    // Keep the last good settings over a database hiccup; defaults before the first read.
    console.error('integration settings read failed:', err.message);
    value = cached ? cached.value : withDefaults(null);
  }
  cached = { at: Date.now(), value };
  return value;
}

// After a save, so the next request sees it on this server at once.
function set(stored) {
  cached = { at: Date.now(), value: withDefaults(stored) };
  return cached.value;
}

// Access-Control-Allow-Origin for the two shared endpoints. app.use(cors()) has already
// set "*"; with a list, only a listed site's pages get the header (other sites' scripts
// then can't read the answer; a direct request still can, the data being public).
function applyCors(req, res, sharing) {
  const list = sharing.allowedOrigins || [];
  if (!list.length) return;
  res.vary('Origin');
  const origin = req.get('Origin');
  if (origin && list.includes(origin.replace(/\/+$/, ''))) res.set('Access-Control-Allow-Origin', origin);
  else res.removeHeader('Access-Control-Allow-Origin');
}

module.exports = { DEFAULTS, ENV_URL, withDefaults, validate, linkBase, get, set, applyCors };
