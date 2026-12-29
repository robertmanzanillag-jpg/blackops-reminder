// Separate from pending_actions and the publication ledger. Store only digests,
// state and timestamps. A GitHub run attempt owns its reservations for at most
// 40 minutes (workflow timeout: 30 minutes). Eligible sources age out by day 7.
import { createHash } from 'node:crypto';

const LEASE = 40 * 60_000;
const RETENTION = 8 * 86400_000;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function renderFingerprint(clip, config, captions) {
  // Exclude mutable rank, views, queue timestamps, intended publication slot
  // and ephemeral runner paths. A new approval or edit remains independently eligible.
  return digest(['streamer-render-v1', clip.id, clip.approval?.pendingActionId, clip.creatorKey,
    clip.sourceUrl, clip.sourceId, clip.vodId, clip.vodOffset, clip.durationSec,
    clip.title, clip.handle, clip.language, config.clipSeconds, config.lanesEnabled, captions]);
}

function parse(raw, now) {
  if (raw == null) return { version: 1, entries: {} };
  let data;
  try { data = JSON.parse(raw); } catch { throw Error('RENDER_HISTORY_INVALID'); }
  if (data?.version !== 1 || !data.entries || typeof data.entries !== 'object' || Array.isArray(data.entries))
    throw Error('RENDER_HISTORY_INVALID');
  const entries = {};
  for (const [id, item] of Object.entries(data.entries)) {
    if (!validHash(id) || !Number.isSafeInteger(item?.at) ||
        !['reserved','ready','done'].includes(item.state) || !validHash(item.batch))
      throw Error('RENDER_HISTORY_INVALID');
    if (now - item.at < (item.state === 'done' ? RETENTION : LEASE)) entries[id] = item;
  }
  return { version: 1, entries };
}

export function renderReceipts({store, owner, attempt, ephemeral = false, clock = Date.now}) {
  if (!owner?.trim() || !attempt?.trim()) throw Error('RENDER_CONTEXT_REQUIRED');
  // A public runner only verifies rendering. Never let a scratch preview
  // count as delivery of a retained private artifact after a visibility change.
  const namespace = (ephemeral ? 'clippers-render-previews:v1:' : 'clippers-render-receipts:v1:') + owner;
  const batch = digest(attempt);
  const change = async fn => {
    let result;
    await store.transact(namespace, async raw => {
      const now = clock();
      const data = parse(raw, now);
      result = fn(data.entries, now);
      return JSON.stringify(data);
    });
    return result;
  };
  return {
    async known() {
      return new Set(Object.keys(parse(await store.read(namespace), clock()).entries));
    },
    claim(id) {
      if (!validHash(id)) throw Error('RENDER_KEY_INVALID');
      return change((entries, at) => {
        if (entries[id]) return false;
        entries[id] = {state:'reserved', batch, at};
        return true;
      });
    },
    ready(id) {
      return change((entries, at) => {
        if (entries[id]?.batch !== batch || entries[id].state !== 'reserved') throw Error('RENDER_LEASE_LOST');
        entries[id] = {state:'ready', batch, at};
      });
    },
    release(id) {
      return change(entries => {
        if (entries[id]?.batch === batch && entries[id].state !== 'done') delete entries[id];
      });
    },
    finish(success) {
      return change((entries, at) => {
        let confirmed = 0;
        for (const [id, item] of Object.entries(entries)) {
          if (item.batch !== batch || item.state === 'done') continue;
          if (success === true && item.state === 'ready') {
            entries[id] = {state:'done', batch, at};
            confirmed++;
          } else delete entries[id];
        }
        return confirmed;
      });
    }
  };
}
