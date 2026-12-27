-- ============================================================================
-- DIGITAL SMART ID — Supabase schema (project vbqfqxajvcbjsafpuvqw)
-- ----------------------------------------------------------------------------
-- The Node backend is the only database client: it authenticates with the
-- service-role key and pushes the full application state through the
-- dsid_sync_state(jsonb) RPC, which keeps the snapshot (dsid_state) and the
-- normalised read-model tables below in sync.
--
-- Security posture:
--   * RLS is enabled on every dsid_* table with NO permissive policies.
--   * Privileges are revoked from anon / authenticated; only service_role
--     (the server-side key) can touch these tables or call the RPC.
--   * dsid_state holds the encrypted APAAR ciphertext, PBKDF2 password hashes
--     and the server signing keys — it must never be exposed to clients.
--   * Existing tables of other applications in this project are untouched.
-- ============================================================================

create table if not exists public.dsid_state (
  id text primary key,
  data jsonb not null,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);

create table if not exists public.dsid_settings (
  id integer primary key check (id = 1),
  data jsonb not null default '{}'::jsonb,
  institution jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.dsid_users (
  id text primary key,
  role text not null,
  name text not null,
  title text,
  email text,
  identifiers text[] not null default '{}',
  core boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.dsid_students (
  id text primary key,
  kind text not null check (kind in ('live', 'cohort')),
  roll text not null unique,
  name text not null,
  email text,
  dept_code text,
  dept_name text,
  year text,
  attendance_pct numeric(5, 1),
  dues numeric(12, 2) not null default 0,
  below_threshold boolean not null default false,
  joined_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists dsid_students_dept_idx on public.dsid_students (dept_code);
create index if not exists dsid_students_dues_idx on public.dsid_students (dues desc);

create table if not exists public.dsid_subjects (
  id text primary key,
  code text not null unique,
  name text not null,
  faculty text,
  credits integer,
  attended integer not null default 0,
  held integer not null default 0,
  pct numeric(5, 1),
  status text,
  updated_at timestamptz not null default now()
);

create table if not exists public.dsid_timetable_slots (
  id text primary key,
  day text not null,
  start_time text not null,
  end_time text not null,
  subject_id text,
  room text,
  status text
);
create index if not exists dsid_timetable_day_idx on public.dsid_timetable_slots (day, start_time);

create table if not exists public.dsid_documents (
  id text primary key,
  name text not null,
  category text,
  size_bytes bigint,
  mime text,
  status text,
  source text,
  uploaded_at timestamptz
);

create table if not exists public.dsid_canteen_items (
  id text primary key,
  name text not null,
  price numeric(10, 2) not null,
  category text,
  icon text,
  available boolean not null default true
);

create table if not exists public.dsid_ledger_entries (
  id text primary key,
  student_id text not null,
  student_kind text not null check (student_kind in ('live', 'cohort')),
  type text not null check (type in ('debit', 'credit')),
  title text,
  detail text,
  amount numeric(12, 2) not null,
  method text,
  ref text,
  receipt_id text,
  icon text,
  recorded_by text,
  at timestamptz
);
create index if not exists dsid_ledger_entries_student_idx on public.dsid_ledger_entries (student_id, at desc);
create index if not exists dsid_ledger_entries_at_idx on public.dsid_ledger_entries (at desc);

create table if not exists public.dsid_receipts (
  id text primary key,
  student_id text not null,
  student_name text,
  student_roll text,
  number text,
  kind text,
  amount numeric(12, 2) not null,
  method text,
  ref text,
  note text,
  balance_after numeric(12, 2),
  cycle_label text,
  at timestamptz
);
create index if not exists dsid_receipts_student_idx on public.dsid_receipts (student_id, at desc);

create table if not exists public.dsid_notifications (
  id text primary key,
  title text,
  body text,
  tone text,
  icon text,
  kind text,
  read boolean not null default false,
  at timestamptz
);

create table if not exists public.dsid_notices (
  id text primary key,
  title text,
  message text,
  at timestamptz,
  by text
);

create table if not exists public.dsid_activity (
  id text primary key,
  type text,
  text text,
  page text,
  at timestamptz
);

create table if not exists public.dsid_audit_logs (
  id text primary key,
  seq integer,
  at timestamptz,
  actor text,
  role text,
  action text,
  detail text,
  status text,
  ref text,
  prev_hash text,
  hash text,
  synced_at timestamptz not null default now()
);
create index if not exists dsid_audit_logs_at_idx on public.dsid_audit_logs (at desc);
create index if not exists dsid_audit_logs_action_idx on public.dsid_audit_logs (action);

create table if not exists public.dsid_qr_tokens (
  jti text primary key,
  sub text,
  scenario text,
  issued_by text,
  issued_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz
);
create index if not exists dsid_qr_tokens_expires_idx on public.dsid_qr_tokens (expires_at);

-- ---------------------------------------------------------------------------
-- Row level security + privileges
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  tables text[] := array[
    'dsid_state', 'dsid_settings', 'dsid_users', 'dsid_students', 'dsid_subjects',
    'dsid_timetable_slots', 'dsid_documents', 'dsid_canteen_items', 'dsid_ledger_entries',
    'dsid_receipts', 'dsid_notifications', 'dsid_notices', 'dsid_activity',
    'dsid_audit_logs', 'dsid_qr_tokens'
  ];
begin
  foreach t in array tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- dsid_sync_state: single-call transactional mirror of the application state
-- ---------------------------------------------------------------------------
create or replace function public.dsid_sync_state(p_state jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_live_id text := p_state->'student'->>'id';
  v_min_att numeric := coalesce((p_state->'settings'->>'minAttendancePercent')::numeric, 75);
  v_live_att numeric := 0;
  v_live_balance numeric := 0;
  v_audit_count integer := 0;
  v_result jsonb;
begin
  if p_state is null or jsonb_typeof(p_state) <> 'object' then
    raise exception 'p_state must be a JSON object';
  end if;

  -- 1. snapshot ------------------------------------------------------------
  insert into public.dsid_state (id, data, version, updated_at)
  values ('primary', p_state, coalesce((p_state->'meta'->>'version')::int, 1), now())
  on conflict (id) do update
    set data = excluded.data, version = excluded.version, updated_at = now();

  -- 2. settings ------------------------------------------------------------
  delete from public.dsid_settings where id = 1;
  insert into public.dsid_settings (id, data, institution, updated_at)
  values (1, coalesce(p_state->'settings', '{}'::jsonb), coalesce(p_state->'institution', '{}'::jsonb), now());

  -- 3. users (no password material) ----------------------------------------
  delete from public.dsid_users where id is not null;
  insert into public.dsid_users (id, role, name, title, email, identifiers, core, updated_at)
  select
    u->>'id', u->>'role', u->>'name', u->>'title',
    coalesce(u->'identifiers'->>0, ''),
    coalesce(array(select jsonb_array_elements_text(coalesce(u->'identifiers', '[]'::jsonb))), '{}'),
    coalesce((u->>'core')::boolean, false),
    now()
  from jsonb_array_elements(coalesce(p_state->'users', '[]'::jsonb)) u;

  -- 4. live attendance + ledger balance ------------------------------------
  select coalesce(round(sum((s->>'attended')::numeric) / nullif(sum((s->>'held')::numeric), 0) * 100, 1), 0)
    into v_live_att
    from jsonb_array_elements(coalesce(p_state->'attendance'->'subjects', '[]'::jsonb)) s;

  select coalesce(sum(case when e->>'type' = 'debit' then (e->>'amount')::numeric else -(e->>'amount')::numeric end), 0)
    into v_live_balance
    from jsonb_array_elements(coalesce(p_state->'ledger'->'entries', '[]'::jsonb)) e;

  -- 5. students (live demo student + cohort) --------------------------------
  delete from public.dsid_students where id is not null;
  insert into public.dsid_students (id, kind, roll, name, email, dept_code, dept_name, year, attendance_pct, dues, below_threshold, joined_at, updated_at)
  values (
    v_live_id, 'live',
    p_state->'student'->>'roll_number', p_state->'student'->>'name', p_state->'student'->>'email',
    p_state->'student'->>'department_code', p_state->'student'->>'department_name', p_state->'student'->>'year',
    round(v_live_att, 1), greatest(0, round(v_live_balance, 2)), v_live_att < v_min_att,
    to_timestamp(coalesce((p_state->'meta'->>'createdAt')::double precision, 0) / 1000.0), now()
  );
  insert into public.dsid_students (id, kind, roll, name, email, dept_code, dept_name, year, attendance_pct, dues, below_threshold, joined_at, updated_at)
  select
    c->>'id', 'cohort', c->>'roll', c->>'name', c->>'email', c->>'deptCode', c->>'deptName', c->>'year',
    round(coalesce((c->>'attendancePct')::numeric, 0), 1),
    greatest(0, round(
      coalesce((c->>'dues')::numeric, 0)
      + coalesce((select sum((e->>'amount')::numeric) from jsonb_array_elements(coalesce(c->'ledger'->'entries', '[]'::jsonb)) e where e->>'type' = 'debit'), 0)
      - coalesce((select sum((e->>'amount')::numeric) from jsonb_array_elements(coalesce(c->'ledger'->'entries', '[]'::jsonb)) e where e->>'type' = 'credit'), 0)
    , 2)),
    coalesce((c->>'attendancePct')::numeric, 0) < v_min_att,
    case when c->>'joinedAt' is not null then to_timestamp((c->>'joinedAt')::double precision / 1000.0) else null end,
    now()
  from jsonb_array_elements(coalesce(p_state->'cohort', '[]'::jsonb)) c
  where c->>'id' is not null;

  -- 6. subjects -------------------------------------------------------------
  delete from public.dsid_subjects where id is not null;
  insert into public.dsid_subjects (id, code, name, faculty, credits, attended, held, pct, status, updated_at)
  select
    x.id, x.code, x.name, x.faculty, x.credits, x.attended, x.held, x.pct,
    case
      when x.held = 0 then 'nodata'
      when x.pct < v_min_att then case when x.pct < v_min_att - 8 then 'critical' else 'risk' end
      when x.pct < v_min_att + 5 then 'watch'
      else 'safe'
    end,
    now()
  from (
    select
      s->>'id' as id, s->>'code' as code, s->>'name' as name, s->>'faculty' as faculty,
      coalesce((s->>'credits')::int, 0) as credits,
      coalesce((s->>'attended')::int, 0) as attended,
      coalesce((s->>'held')::int, 0) as held,
      round(coalesce((s->>'attended')::numeric / nullif((s->>'held')::numeric, 0) * 100, 0), 1) as pct
    from jsonb_array_elements(coalesce(p_state->'attendance'->'subjects', '[]'::jsonb)) s
  ) x;

  -- 7. timetable slots ------------------------------------------------------
  delete from public.dsid_timetable_slots where id is not null;
  insert into public.dsid_timetable_slots (id, day, start_time, end_time, subject_id, room, status)
  select t->>'id', t->>'day', t->>'start', t->>'end', t->>'subjectId', t->>'room', nullif(t->>'status', '')
  from jsonb_array_elements(coalesce(p_state->'timetable'->'slots', '[]'::jsonb)) t;

  -- 8. documents (metadata only — file bytes stay out of the database) ------
  delete from public.dsid_documents where id is not null;
  insert into public.dsid_documents (id, name, category, size_bytes, mime, status, source, uploaded_at)
  select
    d->>'id', d->>'name', d->>'category', coalesce((d->>'size')::bigint, 0), d->>'mime', d->>'status', d->>'source',
    case when d->>'uploadedAt' is not null then to_timestamp((d->>'uploadedAt')::double precision / 1000.0) else null end
  from jsonb_array_elements(coalesce(p_state->'documents', '[]'::jsonb)) d;

  -- 9. canteen menu ---------------------------------------------------------
  delete from public.dsid_canteen_items where id is not null;
  insert into public.dsid_canteen_items (id, name, price, category, icon, available)
  select i->>'id', i->>'name', round(coalesce((i->>'price')::numeric, 0), 2), i->>'category', i->>'icon', coalesce((i->>'available')::boolean, true)
  from jsonb_array_elements(coalesce(p_state->'canteen'->'items', '[]'::jsonb)) i;

  -- 10. ledger entries (live ledger + cohort ledgers) -----------------------
  delete from public.dsid_ledger_entries where id is not null;
  insert into public.dsid_ledger_entries (id, student_id, student_kind, type, title, detail, amount, method, ref, receipt_id, icon, recorded_by, at)
  select
    e->>'id', v_live_id, 'live', e->>'type', e->>'title', e->>'detail', round(coalesce((e->>'amount')::numeric, 0), 2),
    e->>'method', e->>'ref', e->>'receiptId', e->>'icon', e->>'recordedBy',
    case when e->>'at' is not null then to_timestamp((e->>'at')::double precision / 1000.0) else null end
  from jsonb_array_elements(coalesce(p_state->'ledger'->'entries', '[]'::jsonb)) e
  where e->>'id' is not null;

  insert into public.dsid_ledger_entries (id, student_id, student_kind, type, title, detail, amount, method, ref, receipt_id, icon, recorded_by, at)
  select
    e->>'id', c->>'id', 'cohort', e->>'type', e->>'title', e->>'detail', round(coalesce((e->>'amount')::numeric, 0), 2),
    e->>'method', e->>'ref', e->>'receiptId', e->>'icon', e->>'recordedBy',
    case when e->>'at' is not null then to_timestamp((e->>'at')::double precision / 1000.0) else null end
  from jsonb_array_elements(coalesce(p_state->'cohort', '[]'::jsonb)) c
  cross join lateral jsonb_array_elements(coalesce(c->'ledger'->'entries', '[]'::jsonb)) e
  where e->>'id' is not null;

  -- 11. receipts ------------------------------------------------------------
  delete from public.dsid_receipts where id is not null;
  insert into public.dsid_receipts (id, student_id, student_name, student_roll, number, kind, amount, method, ref, note, balance_after, cycle_label, at)
  select
    r->>'id', v_live_id, r->>'studentName', r->>'studentRoll', r->>'number', r->>'kind',
    round(coalesce((r->>'amount')::numeric, 0), 2), r->>'method', r->>'ref', r->>'note',
    round(coalesce((r->>'balanceAfter')::numeric, 0), 2), r->>'cycleLabel',
    case when r->>'at' is not null then to_timestamp((r->>'at')::double precision / 1000.0) else null end
  from jsonb_array_elements(coalesce(p_state->'ledger'->'receipts', '[]'::jsonb)) r
  where r->>'id' is not null;

  insert into public.dsid_receipts (id, student_id, student_name, student_roll, number, kind, amount, method, ref, note, balance_after, cycle_label, at)
  select
    r->>'id', c->>'id', r->>'studentName', r->>'studentRoll', r->>'number', r->>'kind',
    round(coalesce((r->>'amount')::numeric, 0), 2), r->>'method', r->>'ref', r->>'note',
    round(coalesce((r->>'balanceAfter')::numeric, 0), 2), r->>'cycleLabel',
    case when r->>'at' is not null then to_timestamp((r->>'at')::double precision / 1000.0) else null end
  from jsonb_array_elements(coalesce(p_state->'cohort', '[]'::jsonb)) c
  cross join lateral jsonb_array_elements(coalesce(c->'ledger'->'receipts', '[]'::jsonb)) r
  where r->>'id' is not null;

  -- 12. notifications, notices, activity ------------------------------------
  delete from public.dsid_notifications where id is not null;
  insert into public.dsid_notifications (id, title, body, tone, icon, kind, read, at)
  select
    n->>'id', n->>'title', n->>'body', n->>'tone', n->>'icon', n->>'kind', coalesce((n->>'read')::boolean, false),
    case when n->>'at' is not null then to_timestamp((n->>'at')::double precision / 1000.0) else null end
  from jsonb_array_elements(coalesce(p_state->'notifications', '[]'::jsonb)) n
  where n->>'id' is not null;

  delete from public.dsid_notices where id is not null;
  insert into public.dsid_notices (id, title, message, at, by)
  select
    n->>'id', n->>'title', n->>'message',
    case when n->>'at' is not null then to_timestamp((n->>'at')::double precision / 1000.0) else null end,
    n->>'by'
  from jsonb_array_elements(coalesce(p_state->'notices', '[]'::jsonb)) n
  where n->>'id' is not null;

  delete from public.dsid_activity where id is not null;
  insert into public.dsid_activity (id, type, text, page, at)
  select
    a->>'id', a->>'type', a->>'text', a->>'page',
    case when a->>'at' is not null then to_timestamp((a->>'at')::double precision / 1000.0) else null end
  from jsonb_array_elements(coalesce(p_state->'activity', '[]'::jsonb)) a
  where a->>'id' is not null;

  -- 13. hash-chained audit log (exact mirror of the server chain) ------------
  v_audit_count := jsonb_array_length(coalesce(p_state->'audit', '[]'::jsonb));
  delete from public.dsid_audit_logs where id is not null;
  insert into public.dsid_audit_logs (id, seq, at, actor, role, action, detail, status, ref, prev_hash, hash, synced_at)
  select
    a->>'id',
    (v_audit_count - ord + 1),
    case when a->>'at' is not null then to_timestamp((a->>'at')::double precision / 1000.0) else null end,
    a->>'actor', a->>'role', a->>'action', a->>'detail', a->>'status', a->>'ref', a->>'prev', a->>'hash', now()
  from jsonb_array_elements(coalesce(p_state->'audit', '[]'::jsonb)) with ordinality as t(a, ord)
  where a->>'id' is not null;

  -- 14. QR token registry (jti only — never personal data) -------------------
  delete from public.dsid_qr_tokens where jti is not null;
  insert into public.dsid_qr_tokens (jti, sub, scenario, issued_by, issued_at, expires_at, created_at)
  select
    kv.key, kv.value->>'sub', kv.value->>'scenario', kv.value->>'issuedBy',
    case when kv.value->>'iat' is not null then to_timestamp((kv.value->>'iat')::double precision) else null end,
    case when kv.value->>'exp' is not null then to_timestamp((kv.value->>'exp')::double precision) else null end,
    case when kv.value->>'createdAt' is not null then to_timestamp((kv.value->>'createdAt')::double precision / 1000.0) else null end
  from jsonb_each(coalesce(p_state->'credentials', '{}'::jsonb)) kv;

  v_result := jsonb_build_object(
    'ok', true,
    'state_version', coalesce((p_state->'meta'->>'version')::int, 1),
    'students', (select count(*) from public.dsid_students),
    'subjects', (select count(*) from public.dsid_subjects),
    'audit_logs', (select count(*) from public.dsid_audit_logs),
    'ledger_entries', (select count(*) from public.dsid_ledger_entries),
    'qr_tokens', (select count(*) from public.dsid_qr_tokens),
    'synced_at', now()
  );
  return v_result;
end;
$$;

revoke all on function public.dsid_sync_state(jsonb) from public, anon, authenticated;
grant execute on function public.dsid_sync_state(jsonb) to service_role;

comment on table public.dsid_state is 'DIGITAL SMART ID full state snapshot — service_role only (contains encrypted APAAR, password hashes and signing keys).';
comment on function public.dsid_sync_state(jsonb) is 'Atomically stores the DIGITAL SMART ID snapshot and refreshes the normalised dsid_* read-model tables.';
