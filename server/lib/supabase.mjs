/* ------------------------------------------------------------------
   Supabase persistence adapter (PostgREST over fetch, zero deps)

   The DIGITAL SMART ID backend keeps an in-memory working copy for fast
   synchronous domain logic and mirrors every write to Supabase Postgres
   through the `dsid_sync_state(jsonb)` RPC:

     - `dsid_state` holds the full encrypted state snapshot
       (encrypted APAAR ciphertext, PBKDF2 hashes, Ed25519 signing keys).
     - Normalised read-model tables (`dsid_students`, `dsid_ledger_entries`,
       `dsid_audit_logs`, …) are rebuilt atomically in the same call.
     - All `dsid_*` tables have RLS enabled with no policies and privileges
       revoked from anon/authenticated — only the service-role key (which
       never leaves the Node server) can read or write them.

   Configuration (environment / .env):
     SUPABASE_URL               https://<ref>.supabase.co
     SUPABASE_SERVICE_ROLE_KEY  service_role key (SUPABASE_SECRET_KEY accepted)
     SUPABASE_STATE_ID          snapshot row id (default "primary")
     DISABLE_SUPABASE=1         force the local JSON store
     SYNC_DEBOUNCE_MS           debounce window for write-through sync (default 120)
   ------------------------------------------------------------------ */
import './env.mjs';

const URL_RAW = (process.env.SUPABASE_URL || 'https://vbqfqxajvcbjsafpuvqw.supabase.co').trim().replace(/\/+$/, '');
const KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
const STATE_ID = (process.env.SUPABASE_STATE_ID || 'primary').trim();
const DISABLED = String(process.env.DISABLE_SUPABASE || '') === '1';
const DEBOUNCE_MS = Math.max(0, Number(process.env.SYNC_DEBOUNCE_MS || 120));

export const supabaseConfig = {
  url: URL_RAW,
  projectRef: (() => {
    try { return new URL(URL_RAW).hostname.split('.')[0]; } catch (_) { return ''; }
  })(),
  configured: Boolean(KEY) && !DISABLED,
  disabled: DISABLED,
  stateId: STATE_ID,
};

const status = {
  driver: 'local',
  mode: 'local',
  lastSyncAt: null,
  lastPulledAt: null,
  lastRemoteUpdatedAt: null,
  syncing: false,
  lastError: null,
  syncCount: 0,
  pending: false,
  lastResult: null,
};

let timer = null;
let inflight = null;
let dirty = false;
let queuedState = null;
let getStateFn = null;
let onSyncedFn = null;

/** Adapter health, surfaced through GET /api/health. */
export function persistenceInfo() {
  return {
    driver: status.driver,
    mode: status.mode,
    projectRef: supabaseConfig.projectRef || null,
    stateId: STATE_ID,
    lastSyncAt: status.lastSyncAt,
    lastPulledAt: status.lastPulledAt,
    syncing: status.syncing,
    syncCount: status.syncCount,
    pending: status.pending,
    lastError: status.lastError,
    tables: status.lastResult ? {
      students: status.lastResult.students,
      subjects: status.lastResult.subjects,
      audit_logs: status.lastResult.audit_logs,
      ledger_entries: status.lastResult.ledger_entries,
      qr_tokens: status.lastResult.qr_tokens,
    } : null,
  };
}

function headers(extra = {}) {
  return {
    apikey: KEY,
    Authorization: `Bearer ${KEY}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...extra,
  };
}

async function request(pathname, { method = 'GET', body, timeoutMs = 12000, prefer } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const h = headers(prefer ? { Prefer: prefer } : {});
    const res = await fetch(`${URL_RAW}${pathname}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
    if (!res.ok) {
      const msg = (json && (json.message || json.error_description || json.error || json.hint)) || text.slice(0, 200) || `HTTP ${res.status}`;
      const err = new Error(`Supabase ${method} ${pathname.split('?')[0]} → ${res.status}: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(t);
  }
}

/** Pull the state snapshot. Returns the stored app-state object, or null when none exists yet. */
export async function pullState() {
  if (!supabaseConfig.configured) return null;
  const rows = await request(`/rest/v1/dsid_state?id=eq.${encodeURIComponent(STATE_ID)}&select=data,version,updated_at`);
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const data = rows[0].data;
  if (!data || typeof data !== 'object') return null;
  status.lastPulledAt = new Date().toISOString();
  status.lastRemoteUpdatedAt = rows[0].updated_at || null;
  return data;
}

/** Check remote updated_at and pull the full state snapshot only if another instance wrote a newer version. */
export async function pullStateIfNewer() {
  if (!supabaseConfig.configured) return { changed: false, data: null };
  const metaRows = await request(`/rest/v1/dsid_state?id=eq.${encodeURIComponent(STATE_ID)}&select=version,updated_at`, { timeoutMs: 6000 });
  if (!Array.isArray(metaRows) || metaRows.length === 0) return { changed: false, data: null };
  const remoteUpdatedAt = metaRows[0].updated_at || null;
  if (remoteUpdatedAt && status.lastRemoteUpdatedAt && remoteUpdatedAt === status.lastRemoteUpdatedAt) {
    return { changed: false, data: null };
  }
  const data = await pullState();
  return { changed: !!data, data };
}

export function hasPendingSync() {
  return Boolean(dirty || inflight || timer);
}

/** Push a full state snapshot through the transactional RPC. */
export async function pushState(state) {
  if (!supabaseConfig.configured) return null;
  // Never persist live session ids to the database — sessions are process-local.
  const snapshot = { ...state };
  delete snapshot.sessions;
  const result = await request('/rest/v1/rpc/dsid_sync_state', { method: 'POST', body: { p_state: snapshot }, timeoutMs: 20000 });
  status.lastResult = result || null;
  status.lastSyncAt = new Date().toISOString();
  status.syncCount += 1;
  status.lastError = null;
  status.driver = 'supabase';
  status.mode = 'supabase';
  if (result && result.updated_at) status.lastRemoteUpdatedAt = result.updated_at;
  else {
    // Refresh remote updated_at so this instance knows its own write is current
    try {
      const metaRows = await request(`/rest/v1/dsid_state?id=eq.${encodeURIComponent(STATE_ID)}&select=updated_at`, { timeoutMs: 5000 });
      if (Array.isArray(metaRows) && metaRows[0]?.updated_at) status.lastRemoteUpdatedAt = metaRows[0].updated_at;
    } catch (_) { /* ignore */ }
  }
  if (state.meta) state.meta.lastSyncedAt = Date.now();
  if (onSyncedFn) { try { onSyncedFn(status.lastSyncAt, result); } catch (_) { /* ignore */ } }
  return result;
}

/** Configure the sync queue. `getState` returns the live state object to push. */
export function configureSync({ getState, onSynced } = {}) {
  getStateFn = getState;
  onSyncedFn = onSynced || null;
}

/** Queue a debounced write-through sync of the current state. */
export function scheduleSync(state) {
  if (!supabaseConfig.configured) return;
  queuedState = state || (getStateFn ? getStateFn() : null);
  dirty = true;
  status.pending = true;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    runSync().catch(() => {});
  }, DEBOUNCE_MS);
  if (timer.unref) timer.unref();
}

async function runSync() {
  if (!supabaseConfig.configured || !dirty) return inflight;
  if (inflight) return inflight;
  dirty = false;
  const snapshot = queuedState || (getStateFn ? getStateFn() : null);
  if (!snapshot) { status.pending = false; return null; }
  status.syncing = true;
  inflight = (async () => {
    try {
      await pushState(snapshot);
    } catch (e) {
      dirty = true; // keep the write pending so the next tick retries
      status.lastError = e.message;
      status.driver = 'supabase';
      status.mode = 'local-fallback';
      console.error('[supabase] sync failed:', e.message);
    } finally {
      status.syncing = false;
      inflight = null;
    }
    if (dirty && queuedState) {
      // coalesce rapid writes into one follow-up sync
      if (!timer) {
        timer = setTimeout(() => { timer = null; runSync().catch(() => {}); }, DEBOUNCE_MS);
        if (timer.unref) timer.unref();
      }
    } else if (!dirty) {
      status.pending = false;
    }
    return status.lastResult;
  })();
  return inflight;
}

/** Flush any pending sync immediately (used on shutdown and by tests). */
export async function flushSync() {
  if (!supabaseConfig.configured) return null;
  if (timer) { clearTimeout(timer); timer = null; }
  while (dirty || inflight) {
    if (inflight) { try { await inflight; } catch (_) { /* handled */ } }
    if (!dirty) break;
    try { await runSync(); } catch (_) { break; }
    if (status.lastError && dirty) break; // avoid infinite retry loops when offline
  }
  return status.lastResult;
}

/** Mark the adapter as running in local-only mode (Supabase disabled/unreachable at boot). */
export function markLocalMode(reason) {
  status.driver = 'local';
  status.mode = reason === 'disabled' ? 'local' : 'local-fallback';
  if (reason && reason !== 'disabled') status.lastError = reason;
}

export function markSupabaseMode() {
  status.driver = 'supabase';
  status.mode = 'supabase';
  status.lastError = null;
}
