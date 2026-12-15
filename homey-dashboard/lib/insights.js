// Reading one Insights log over Homey's Web API.

import { homeyFetch } from './homey';

function rawEntries(body) {
  // Known response shapes across firmware versions: a bare array of {t,v},
  // or an object carrying the samples under `entries` or `values`.
  if (Array.isArray(body)) return body;
  if (Array.isArray(body && body.entries)) return body.entries;
  if (Array.isArray(body && body.values)) return body.values;
  return Object.values(body || {});
}

/**
 * The entries of a log as [{ t, v }], or null when no form of the request was answered.
 * Per Athom's own homey-api client (v3) the path is /log/:uri/:id/entry, where :uri is
 * "homey:device:<deviceId>" and :id the FULL composite log id. Older firmware used the bare
 * capability id, so `ids` lists the forms to try, in order.
 * `type` is the log's type: 'number' or 'boolean' (a boolean log holds only its changes).
 */
export async function insightEntries(session, { uri, ids, resolution = null, type = 'number' }) {
  let answered = false;
  for (const id of ids) {
    const query = resolution ? `?resolution=${encodeURIComponent(resolution)}` : '';
    try {
      const body = await homeyFetch(session, `/api/manager/insights/log/${encodeURIComponent(uri)}/${encodeURIComponent(id)}/entry${query}`);
      answered = true;
      const entries = rawEntries(body)
        .filter((entry) => entry && entry.t && (typeof entry.v === 'number' || (type === 'boolean' && typeof entry.v === 'boolean')))
        .map((entry) => ({ t: entry.t, v: type === 'boolean' ? !!entry.v : entry.v }));
      // Empty may mean "wrong endpoint shape answered politely" — try the next
      // form before accepting an empty result.
      if (entries.length) return entries;
    } catch { /* try the next form */ }
  }
  return answered ? [] : null;
}

/** insightEntries for a device's capability. */
export function capabilityEntries(session, deviceId, capId, opts = {}) {
  const uri = `homey:device:${deviceId}`;
  return insightEntries(session, { uri, ids: [`${uri}:${capId}`, capId], ...opts });
}
