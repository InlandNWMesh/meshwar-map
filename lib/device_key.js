// INWW-65: the optional radio link sent with an upload.
//   deviceKey: "A1B2C3D4"   the first 8 hex of the radio's public key (opt-in)
//   deviceKeyOptOut: true   the contributor turned the setting off: forget their radios
// Returns {action: 'link', prefix} | {action: 'forget'} | {action: 'none'}.
function parseDeviceKey(body) {
  if (body && body.deviceKeyOptOut === true) return { action: 'forget' };
  const k = body && body.deviceKey;
  if (typeof k === 'string' && /^[0-9a-fA-F]{8}$/.test(k.trim())) {
    return { action: 'link', prefix: k.trim().toUpperCase() };
  }
  return { action: 'none' };
}

async function applyDeviceKey(db, userId, body) {
  const d = parseDeviceKey(body);
  if (d.action === 'link') {
    await db.query(
      `INSERT INTO contributor_devices (user_id, key_prefix) VALUES ($1, $2)
       ON CONFLICT (user_id, key_prefix) DO UPDATE SET last_seen = NOW()`,
      [userId, d.prefix]);
  } else if (d.action === 'forget') {
    await db.query('DELETE FROM contributor_devices WHERE user_id = $1', [userId]);
  }
  return d.action;
}

module.exports = { parseDeviceKey, applyDeviceKey };
