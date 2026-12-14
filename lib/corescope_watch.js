'use strict';

// Alerts when wardrive can't reach CoreScope (repeater positions, radio names).
// The map keeps serving its last copy, so an outage is quiet without this. Every
// CHECK_MS the watcher makes sure the cached copy is fresh (a fetch only happens when
// it's older than 15 min, or the last fetch failed), then looks at how fetches went:
// failing for HOLD_MS sends one alert, the next good fetch sends one "resolved".
// Turning the integration off, or pointing it at another server, ends an outage too.

const CHECK_MS = 5 * 60 * 1000;
const HOLD_MS = 15 * 60 * 1000;

function minutes(ms) {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function makeWatch({ getSettings, ensureFresh, getStatus, send, now = () => Date.now(), holdMs = HOLD_MS }) {
  const state = { url: null, failingSince: null, alerted: false };

  async function end(reason) {
    if (state.alerted) {
      await send({
        level: 'resolved',
        title: 'Wardrive · CoreScope reachable again',
        message: `${reason} after ${minutes(now() - state.failingSince)}.`,
      });
    }
    state.failingSince = null;
    state.alerted = false;
  }

  async function tick() {
    let s;
    try { s = await getSettings(); } catch (_) { return; }
    const url = s && s.corescope && s.corescope.enabled ? s.corescope.url : null;
    if (url !== state.url) {
      if (state.url) await end(url ? `Settings now point to ${url}` : 'The CoreScope integration was turned off');
      state.url = url;
    }
    if (!url) return;

    await ensureFresh();
    const st = getStatus();
    if (st.url !== url) return;                         // no fetch of this server yet
    const okAt = st.lastOkAt ? Date.parse(st.lastOkAt) : 0;
    const errAt = st.lastErrorAt ? Date.parse(st.lastErrorAt) : 0;

    if (errAt > okAt) {
      if (!state.failingSince) state.failingSince = errAt;
      if (!state.alerted && now() - state.failingSince >= holdMs) {
        state.alerted = true;
        const copy = st.cachedAt ? `The map is showing repeater positions from ${st.cachedAt}.`
          : 'The map has no repeater positions.';
        await send({
          level: 'warning',
          title: "Wardrive · can't reach CoreScope",
          message: `${url} has failed for ${minutes(now() - state.failingSince)}: ${st.lastError || 'unknown error'}. ${copy} Status: wardrive Admin → Integrations.`,
        });
      }
    } else if (okAt) {
      await end(`Fetched ${st.nodes} nodes`);
    }
  }

  return { tick, state };
}

// Started by server.js. Never throws; the timer doesn't keep the process alive.
function start({ integration, repeaters, ntfy }) {
  const w = makeWatch({
    getSettings: () => integration.get(),
    ensureFresh: () => repeaters.ensureFresh(),
    getStatus: () => repeaters.getStatus(),
    send: msg => ntfy.send(msg),
  });
  const run = () => w.tick().catch(err => console.error('CoreScope watch:', err.message));
  setTimeout(run, 30 * 1000).unref();
  setInterval(run, CHECK_MS).unref();
  return w;
}

module.exports = { makeWatch, start, CHECK_MS, HOLD_MS };
