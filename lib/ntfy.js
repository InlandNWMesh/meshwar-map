'use strict';

// Push alerts to the mesh notification system (ntfy, topic mesh-network). Off unless
// NTFY_PASSWORD is set. The login is publish-only, kept in .env on the server, never in git.
// Sending never throws and never takes longer than SEND_TIMEOUT_MS: an alert must not
// break or block what it reports on.

const SEND_TIMEOUT_MS = 10000;
const ICON = 'https://ntfy.lcnb.cc/icons/mesh.png';

function config(env = process.env) {
  return {
    url: (env.NTFY_URL || 'https://ntfy.lcnb.cc').replace(/\/+$/, ''),
    topic: env.NTFY_TOPIC || 'mesh-network',
    user: env.NTFY_USER || 'wardrive',
    password: env.NTFY_PASSWORD || '',
  };
}

function configured(env = process.env) {
  return Boolean(config(env).password);
}

// level: 'warning' | 'critical' | 'resolved' | 'info'
async function send({ title, message, level = 'warning' }, { env = process.env, fetchFn = fetch } = {}) {
  const c = config(env);
  if (!c.password) return false;
  const priority = { critical: 4, warning: 3 }[level] || 2;
  const emoji = { critical: 'rotating_light', warning: 'warning', resolved: 'white_check_mark' }[level] || 'information_source';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
  try {
    const resp = await fetchFn(`${c.url}/`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${c.user}:${c.password}`).toString('base64'),
      },
      body: JSON.stringify({ topic: c.topic, title, message, priority, tags: ['satellite_antenna', emoji], icon: ICON }),
    });
    if (!resp.ok) throw new Error(`ntfy answered HTTP ${resp.status}`);
    return true;
  } catch (err) {
    console.error('ntfy alert not sent:', err.name === 'AbortError' ? 'timeout' : err.message);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { config, configured, send };
