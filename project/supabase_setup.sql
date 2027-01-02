-- =====================================================================
-- New Monis Store Bill (බඩු ඉල්ලීම) – database part, version 1.0.0 (2026-12-30)
-- Supabase project new-monis. Safe to run again: nothing is deleted.
--   * everything is in the private schema storebill; phones only call the public.sb_* functions
--   * item names and units come from the list Main Stores already sends (recipe_private.store_items)
--   * Main Stores scans these bills with its present "Scan Store Request" screen: the two functions it already
--     calls (snacks_store_bill, snacks_store_bill_issue) look here when a bill is not a Snacks bill
-- =====================================================================
create schema if not exists storebill;
revoke all on schema storebill from public, anon, authenticated;

create table if not exists storebill.meta (
  one boolean primary key default true check (one),
  rev bigint not null default 1,
  email_base text not null default 'newmonisstore2026@gmail.com');
insert into storebill.meta default values on conflict do nothing;

create table if not exists storebill.staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique,
  full_name text not null check (char_length(full_name) between 1 and 60),
  role text not null check (role in ('ADMIN','MANAGER','CASHIER')),
  perms text[] not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now());

create table if not exists storebill.sections (
  id text primary key check (id ~ '^[a-z0-9]{1,20}$'),
  si text not null check (char_length(si) between 1 and 40),
  en text not null check (char_length(en) between 1 and 40),
  items jsonb not null default '[]'::jsonb,          -- usual items: Main Stores item ids, in order
  sort int not null default 0,
  active boolean not null default true);

create table if not exists storebill.presets (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  q jsonb not null,                                  -- {section: {item id: quantity}}
  by_name text not null, at timestamptz not null default now());

create table if not exists storebill.bills (
  id text primary key check (id ~ '^SR[0-9]{6}-[A-Z0-9]{4}$'),
  request_id uuid not null unique,                   -- made by the phone: the same save sent twice counts once
  day date not null,
  ordered_by text not null check (char_length(ordered_by) between 1 and 60),
  user_id uuid not null, user_name text not null, role text not null,
  made_at timestamptz not null, saved_at timestamptz not null default now(), offline boolean not null default false,
  note text not null default '',
  version int not null default 1,
  lines jsonb not null,                              -- [{sec, secSi, secEn, sid, si, en, unit, qty, issued?, mfg?, exp?, batch?, remarks?}]
  edit_request uuid, edit_by text, edit_at timestamptz,
  issued_by text, issued_at timestamptz, issue_key text,
  deleted_at timestamptz, deleted_by text, delete_reason text);
create index if not exists bills_day on storebill.bills (day);

create table if not exists storebill.resets (
  request_id uuid primary key, at timestamptz not null default now(), by_name text not null, n int not null);
create table if not exists storebill.archived_bills (
  reset_id uuid not null references storebill.resets(request_id), id text not null, request_id uuid not null, bill jsonb not null,
  primary key (reset_id, id));
create table if not exists storebill.log (
  seq bigint generated always as identity primary key, at timestamptz not null default now(),
  user_id uuid, who text not null, kind text not null, ref text, summary text not null, detail jsonb);

alter table storebill.meta enable row level security;
alter table storebill.staff enable row level security;
alter table storebill.sections enable row level security;
alter table storebill.presets enable row level security;
alter table storebill.bills enable row level security;
alter table storebill.resets enable row level security;
alter table storebill.archived_bills enable row level security;
alter table storebill.log enable row level security;
revoke all on all tables in schema storebill from public, anon, authenticated;

-- the first sections; only when there are none yet
insert into storebill.sections (id, si, en, items, sort)
select * from (values
  ('tea', 'ටී', 'Tea', '["RM-052","RM-051","RM-050","RM-044","RM-006","RM-055","RM-113","RM-132"]'::jsonb, 1),
  ('kottu', 'කොත්තු', 'Kottu', '["RM-079","RM-009","RM-007","RM-175","RM-081","RM-103","RM-045","RM-002","RM-033"]'::jsonb, 2),
  ('grocery', U&'\0D9C\0DCA\200D\0DBB\0DDC\0DC3\0DBB\0DD2', 'Grocery', '["PK-006","PK-003","PK-002","PK-005","RM-147","RM-146","PK-009"]'::jsonb, 3),
  ('juice', 'ෆෘට් ජූස්', 'Fruit juice', '["RM-132","RM-006","RM-085","RM-161","VG-bill-49661c88e3b4726c7a1d1df6431325c3","VG-bill-d0391c354177ae5e3abd3d88b36a0790","RM-147"]'::jsonb, 4),
  ('biscuit', 'බිස්කට්', 'Biscuit', '["PK-006","PK-003","RM-092","RM-087","RM-089","PK-009"]'::jsonb, 5)) v
where not exists (select 1 from storebill.sections);

-- every change raises the revision, so phones fetch the data again only when something changed
create or replace function storebill.bump() returns trigger language plpgsql security definer set search_path to '' as $$
begin update storebill.meta set rev = rev + 1 where one; return null; end $$;
do $$ declare t text; begin
  foreach t in array array['staff','sections','presets','bills','resets'] loop
    execute format('drop trigger if exists bump on storebill.%I', t);
    execute format('create trigger bump after insert or update or delete on storebill.%I for each statement execute function storebill.bump()', t);
  end loop; end $$;

-- ---------------------------------------------------------------- helpers
create or replace function storebill.lk(t timestamptz) returns text language sql stable set search_path to '' as $$
  select to_char(t at time zone 'Asia/Colombo', 'YYYY-MM-DD HH24:MI') $$;
create or replace function storebill.today() returns date language sql stable set search_path to '' as $$
  select (now() at time zone 'Asia/Colombo')::date $$;

-- who is calling. The Stock app's Admin becomes the first Admin here; everybody else is added by an Admin.
create or replace function storebill.me() returns storebill.staff language plpgsql security definer set search_path to '' as $$
declare uid uuid := auth.uid(); s storebill.staff;
begin
  if uid is null then raise exception 'NOT_SIGNED_IN: Please sign in'; end if;
  select * into s from storebill.staff where user_id = uid;
  if s.user_id is null and not exists (select 1 from storebill.staff where role = 'ADMIN' and active) then
    insert into storebill.staff (user_id, username, full_name, role)
      select n.user_id, n.username, left(n.full_name, 60), 'ADMIN' from nm.staff n where n.user_id = uid and n.role = 'ADMIN' and n.active
      on conflict do nothing;
    select * into s from storebill.staff where user_id = uid;
  end if;
  if s.user_id is null then raise exception 'NO_ACCESS: The Admin has not added you to this app yet / Admin තාම ඔයාව මේ ඇප් එකට දාලා නැහැ'; end if;
  if not s.active then raise exception 'NO_ACCESS: Your sign-in is switched off / ඔයාගේ sign-in එක off කරලා'; end if;
  return s;
end $$;
create or replace function storebill.need(perm text) returns storebill.staff language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.me();
begin
  if s.role = 'ADMIN' or (perm <> 'admin' and perm = any(s.perms)) then return s; end if;
  raise exception 'FORBIDDEN: You do not have permission for this / මේකට ඔයාට අවසර නැහැ';
end $$;
create or replace function storebill.note(s storebill.staff, kind text, ref text, summary text, detail jsonb default null) returns void
 language sql security definer set search_path to '' as $$
  insert into storebill.log (user_id, who, kind, ref, summary, detail) values (s.user_id, s.full_name, kind, ref, left(summary, 500), detail) $$;
create or replace function storebill.uid(p jsonb, f text) returns uuid language plpgsql immutable set search_path to '' as $$
begin return (p->>f)::uuid; exception when others then raise exception 'BAD_REQUEST: % is not valid', f; end $$;
create or replace function storebill.dt(p jsonb, f text) returns date language plpgsql stable set search_path to '' as $$
begin
  if coalesce(p->>f, '') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'BAD_REQUEST: Date is not valid'; end if;
  return (p->>f)::date;
exception when others then raise exception 'BAD_REQUEST: Date is not valid'; end $$;

create or replace function storebill.bill_json(b storebill.bills) returns jsonb language sql stable set search_path to '' as $$
  select jsonb_build_object('id', b.id, 'rid', b.request_id, 'day', b.day, 'by', b.ordered_by, 'user', b.user_name, 'role', b.role, 'at', storebill.lk(b.made_at),
    'note', b.note, 'version', b.version, 'lines', b.lines, 'status', case when b.issued_at is null then 'waiting' else 'issued' end,
    'issuedBy', b.issued_by, 'issuedAt', storebill.lk(b.issued_at), 'editBy', b.edit_by, 'editAt', storebill.lk(b.edit_at)) $$;

-- checks the quantities and keeps the names and units of that moment on the bill
create or replace function storebill.clean_lines(v jsonb) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare l jsonb; out jsonb := '[]'::jsonb; s storebill.sections; i record; n numeric; seen text[] := '{}'; k text;
begin
  if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v) not between 1 and 200 then raise exception 'BAD_REQUEST: A bill needs 1 to 200 items'; end if;
  for l in select value from jsonb_array_elements(v) loop
    select * into s from storebill.sections where id = l->>'sec';
    if s.id is null then raise exception 'BAD_REQUEST: A section on this bill is not known'; end if;
    select t.item_id, t.si, t.en, t.unit into i from recipe_private.store_items t where t.item_id = l->>'sid';
    if i.item_id is null then raise exception 'BAD_REQUEST: An item on this bill is not in the Main Stores list'; end if;
    k := s.id || '|' || i.item_id;
    if k = any(seen) then raise exception 'BAD_REQUEST: % is on the bill twice in %', coalesce(i.si, i.en), s.en; end if;
    seen := seen || k;
    if jsonb_typeof(l->'qty') is distinct from 'number' then raise exception 'BAD_REQUEST: Quantity for % is not valid', coalesce(i.si, i.en); end if;
    n := (l->>'qty')::numeric;
    if n <= 0 or n > 1000000 or n <> round(n, 3) or (i.unit in ('pcs','pack') and n <> trunc(n)) then raise exception 'BAD_REQUEST: Quantity for % is not valid', coalesce(i.si, i.en); end if;
    out := out || jsonb_build_array(jsonb_build_object('sec', s.id, 'secSi', s.si, 'secEn', s.en, 'sid', i.item_id, 'si', coalesce(i.si, ''), 'en', regexp_replace(coalesce(i.en, i.si), '\s+', ' ', 'g'), 'unit', i.unit, 'qty', trim_scale(n)));
  end loop;
  return out;
end $$;

-- is the Main Stores scan connected? (another update of the Snacks functions could undo it)
create or replace function storebill.linked() returns boolean language sql stable security definer set search_path to '' as $$
  select count(*) = 2 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('snacks_store_bill','snacks_store_bill_issue') and p.prosrc like '%storebill.main\_%' $$;

create or replace function storebill.boot(s storebill.staff, known text) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare r text; d date := storebill.today(); me jsonb;
begin
  select m.rev || '-' || coalesce((select count(*) || '.' || extract(epoch from max(updated_at))::bigint from recipe_private.store_items), '0') || '-' || d || '-' || s.user_id
    into r from storebill.meta m;
  if known = r then return jsonb_build_object('same', true, 'rev', r); end if;
  return jsonb_build_object('rev', r, 'today', d,
    'me', jsonb_build_object('id', s.user_id, 'username', s.username, 'name', s.full_name, 'role', s.role, 'perms', to_jsonb(s.perms)),
    'items', coalesce((select jsonb_agg(jsonb_build_array(i.item_id, coalesce(i.si, ''), coalesce(i.en, i.si), i.unit, i.active) order by i.en, i.item_id) from recipe_private.store_items i), '[]'::jsonb),
    'sections', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'si', c.si, 'en', c.en, 'items', c.items) order by c.sort, c.id) from storebill.sections c where c.active), '[]'::jsonb),
    'presets', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'q', c.q) order by c.name) from storebill.presets c), '[]'::jsonb),
    'bills', coalesce((select jsonb_agg(storebill.bill_json(b) order by b.made_at desc) from (select * from storebill.bills x
        where x.deleted_at is null and (x.day >= d - 7 or (x.issued_at is null and x.day >= d - 60)) order by x.made_at desc limit 300) b), '[]'::jsonb),
    'reset_at', (select max(at) from storebill.resets),
    'users', case when s.role = 'ADMIN' then (select jsonb_agg(jsonb_build_object('id', t.user_id, 'username', t.username, 'name', t.full_name, 'role', t.role, 'perms', to_jsonb(t.perms), 'active', t.active,
        'own', coalesce(u.raw_user_meta_data->>'store_bill', '') = 'true') order by t.created_at) from storebill.staff t join auth.users u on u.id = t.user_id) end,
    'last_reset', case when s.role = 'ADMIN' then (select jsonb_build_object('by', x.by_name, 'at', storebill.lk(x.at), 'n', x.n) from storebill.resets x order by x.at desc limit 1) end,
    'n_bills', case when s.role = 'ADMIN' then (select count(*) from storebill.bills where deleted_at is null) end,
    'linked', case when s.role = 'ADMIN' then storebill.linked() end);
end $$;

-- ---------------------------------------------------------------- functions the phones call
create or replace function public.sb_boot(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.me();
begin return storebill.boot(s, p->>'rev'); end $$;

-- a new bill: {request_id, id, day, by, note, lines:[{sec, sid, qty}], saved_at, offline}
-- a changed bill: the same with edit: true and the version that was opened
create or replace function public.sb_save_bill(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff; rid uuid := storebill.uid(p, 'request_id'); ed boolean := coalesce((p->>'edit')::boolean, false); b storebill.bills;
  d date := storebill.dt(p, 'day'); who text := btrim(coalesce(p->>'by', '')); made timestamptz := now(); off boolean := coalesce((p->>'offline')::boolean, false); L jsonb; bid text := p->>'id';
begin
  s := storebill.need(case when ed then 'change' else 'make' end);
  if rid is null then raise exception 'BAD_REQUEST: request_id is missing'; end if;
  perform pg_advisory_xact_lock(hashtextextended(rid::text, 7));
  if not coalesce(bid ~ '^SR[0-9]{6}-[A-Z0-9]{4}$', false) then raise exception 'BAD_REQUEST: Bill number is not valid'; end if;
  if char_length(who) not between 1 and 60 then raise exception 'BAD_REQUEST: Enter who is ordering / ඇණවුම් කරන කෙනාගේ නම ගහන්න'; end if;
  if d < storebill.today() - 60 or d > storebill.today() + 60 then raise exception 'BAD_REQUEST: Date is too far from today'; end if;
  if ed then
    select * into b from storebill.bills where id = bid for update;
    if b.id is null or b.deleted_at is not null then raise exception 'NOT_FOUND: This bill was deleted / මේ බිල මකලා'; end if;
    if b.edit_request = rid then return jsonb_build_object('bill', storebill.bill_json(b), 'duplicate', true, 'boot', storebill.boot(s, null)); end if;
    if b.issued_at is not null then raise exception 'CONFLICT: Main Stores already issued this bill, so it cannot be changed / Main Stores එකෙන් බඩු දීලා ඉවරයි'; end if;
    if b.version is distinct from (p->>'version')::int then raise exception 'CONFLICT: % changed this bill. Open it again / % මේ බිල වෙනස් කරලා. ආයෙ අරින්න', b.edit_by, b.edit_by; end if;
    L := storebill.clean_lines(p->'lines');
    perform storebill.note(s, 'bill', bid, 'Bill changed: ' || bid, jsonb_build_object('before', storebill.bill_json(b), 'lines', L, 'by', who, 'day', d));
    update storebill.bills set day = d, ordered_by = who, note = left(btrim(coalesce(p->>'note', '')), 200), lines = L, version = version + 1, edit_request = rid, edit_by = s.full_name, edit_at = now()
     where id = bid returning * into b;
    return jsonb_build_object('bill', storebill.bill_json(b), 'boot', storebill.boot(s, null));
  end if;
  select * into b from storebill.bills where request_id = rid;
  if b.id is not null then return jsonb_build_object('bill', storebill.bill_json(b), 'duplicate', true, 'boot', storebill.boot(s, null)); end if;
  if off and pg_input_is_valid(p->>'saved_at', 'timestamptz') then   -- made without internet: keep the phone's own time
    made := (p->>'saved_at')::timestamptz; if made > now() or made < now() - interval '60 days' then made := now(); end if;
  end if;
  -- made before the Admin's master reset, or already cleared by it: it does not come back
  if exists (select 1 from storebill.archived_bills a where a.request_id = rid) or (off and exists (select 1 from storebill.resets r where r.at > made)) then
    return jsonb_build_object('cleared', true, 'boot', storebill.boot(s, null)); end if;
  if exists (select 1 from storebill.bills x where x.id = bid) or exists (select 1 from storebill.archived_bills a where a.id = bid) or exists (select 1 from snacks_private.store_requests q where q.id = bid) then
    raise exception 'NUMBER_USED: This bill number is already used'; end if;
  L := storebill.clean_lines(p->'lines');
  insert into storebill.bills (id, request_id, day, ordered_by, user_id, user_name, role, made_at, offline, note, lines)
    values (bid, rid, d, who, s.user_id, s.full_name, s.role, made, off, left(btrim(coalesce(p->>'note', '')), 200), L) returning * into b;
  perform storebill.note(s, 'bill', bid, 'Bill made: ' || bid || ' · ' || jsonb_array_length(L) || ' items · ordered by ' || who);
  return jsonb_build_object('bill', storebill.bill_json(b), 'boot', storebill.boot(s, null));
end $$;

create or replace function public.sb_delete_bill(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('change'); b storebill.bills; why text := left(btrim(coalesce(p->>'reason', '')), 200);
begin
  select * into b from storebill.bills where id = p->>'id' for update;
  if b.id is null then raise exception 'NOT_FOUND: Bill not found / බිල හම්බ වුණේ නැහැ'; end if;
  if b.issued_at is not null then raise exception 'CONFLICT: Main Stores already issued this bill, so it cannot be deleted / Main Stores එකෙන් බඩු දීලා ඉවරයි'; end if;
  if b.deleted_at is null then
    if why = '' then raise exception 'BAD_REQUEST: Enter a reason / හේතුව ගහන්න'; end if;
    update storebill.bills set deleted_at = now(), deleted_by = s.full_name, delete_reason = why where id = b.id;
    perform storebill.note(s, 'bill', b.id, 'Bill deleted: ' || b.id || ' · ' || why, storebill.bill_json(b));
  end if;
  return jsonb_build_object('boot', storebill.boot(s, null));
end $$;

-- {id} one bill, or {day} the bills of a day
create or replace function public.sb_bills(p jsonb) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare d date; f text;
begin
  if not exists (select 1 from storebill.staff where user_id = auth.uid() and active) then raise exception 'NO_ACCESS: Ask the Admin to add you'; end if;
  if p ? 'id' then return coalesce((select jsonb_agg(storebill.bill_json(b)) from storebill.bills b where b.id = p->>'id' and b.deleted_at is null), '[]'::jsonb); end if;
  if p ? 'find' then   -- part of a bill number, whatever its day
    f := regexp_replace(upper(coalesce(p->>'find', '')), '[^A-Z0-9]', '', 'g');
    if char_length(f) not between 4 and 20 then raise exception 'BAD_REQUEST: Type at least 4 letters of the bill number / බිල් නම්බර් එකේ අකුරු 4ක්වත් ගහන්න'; end if;
    return coalesce((select jsonb_agg(storebill.bill_json(z) order by z.made_at desc) from (select * from storebill.bills b where replace(upper(b.id), '-', '') like '%' || f || '%' and b.deleted_at is null order by b.made_at desc limit 20) z), '[]'::jsonb);
  end if;
  d := storebill.dt(p, 'day');
  return coalesce((select jsonb_agg(storebill.bill_json(b) order by b.made_at desc) from storebill.bills b where b.day = d and b.deleted_at is null), '[]'::jsonb);
end $$;

-- totals between two days and the list of their bills (the newest 1000): {from, to, by: 'day' | 'month'}
create or replace function public.sb_report(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('report'); a date := storebill.dt(p, 'from'); z date := storebill.dt(p, 'to'); m boolean := p->>'by' = 'month';
begin
  if z < a or z - a > 400 then raise exception 'BAD_REQUEST: Period is not valid'; end if;
  return (with b as (select * from storebill.bills where day between a and z and deleted_at is null),
    x as (select b.issued_at is not null as given, b.made_at, l.value v from b, jsonb_array_elements(b.lines) l),
    t as (select v->>'sec' sec, v->>'sid' sid, v->>'unit' unit, sum((v->>'qty')::numeric) qty, sum(case when given then (v->>'issued')::numeric else 0 end) issued,
            (array_agg(v order by made_at desc))[1] last from x group by 1, 2, 3)
    select jsonb_build_object('n', (select count(*) from b), 'issued', (select count(*) from b where issued_at is not null),
      'bills', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'day', w.day, 'by', w.ordered_by, 'user', w.user_name, 'at', storebill.lk(w.made_at), 'status', case when w.issued_at is null then 'waiting' else 'issued' end,
         'issuedBy', w.issued_by, 'issuedAt', storebill.lk(w.issued_at)) order by w.made_at desc, w.id) from (select * from b order by made_at desc, id limit 1000) w), '[]'::jsonb),
      'lines', coalesce((select jsonb_agg((t.last - 'mfg' - 'exp' - 'batch' - 'remarks') || jsonb_build_object('qty', trim_scale(t.qty), 'issued', trim_scale(coalesce(t.issued, 0))) order by coalesce(c.sort, 999), t.sec, coalesce(o.pos, 999), t.last->>'en')
         from t left join storebill.sections c on c.id = t.sec left join lateral (select e.pos from jsonb_array_elements_text(c.items) with ordinality e(i, pos) where e.i = t.sid limit 1) o on true), '[]'::jsonb),
      'who', coalesce((select jsonb_agg(jsonb_build_array(w.ordered_by, w.n) order by w.n desc, w.ordered_by) from (select ordered_by, count(*) n from b group by 1) w), '[]'::jsonb),
      'parts', coalesce((select jsonb_agg(jsonb_build_object('d', w.d, 'n', w.n, 'who', w.who) order by w.d desc) from (select case when m then date_trunc('month', day)::date else day end d, count(*) n, jsonb_agg(distinct ordered_by) who from b group by 1) w), '[]'::jsonb)));
end $$;

create or replace function public.sb_save_preset(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('preset'); nm text := btrim(coalesce(p->>'name', '')); pid uuid := storebill.uid(p, 'id'); L jsonb;
begin
  if char_length(nm) not between 1 and 60 then raise exception 'BAD_REQUEST: Give the preset a name / නමක් දෙන්න'; end if;
  if pid is null then raise exception 'BAD_REQUEST: id is missing'; end if;
  L := storebill.clean_lines(p->'lines');
  insert into storebill.presets as t (id, name, q, by_name) values (pid, nm, (select jsonb_object_agg(z.sec, z.o) from (select v->>'sec' sec, jsonb_object_agg(v->>'sid', v->'qty') o from jsonb_array_elements(L) v group by 1) z), s.full_name)
    on conflict (id) do update set name = excluded.name, q = excluded.q, by_name = excluded.by_name, at = now();
  perform storebill.note(s, 'preset', pid::text, 'Preset saved: ' || nm, L);
  return jsonb_build_object('boot', storebill.boot(s, null));
end $$;
create or replace function public.sb_delete_preset(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('preset'); t storebill.presets;
begin
  delete from storebill.presets where id = storebill.uid(p, 'id') returning * into t;
  if t.id is not null then perform storebill.note(s, 'preset', t.id::text, 'Preset deleted: ' || t.name, t.q); end if;
  return jsonb_build_object('boot', storebill.boot(s, null));
end $$;

-- {id?, si, en, items} or {order: [ids]}
create or replace function public.sb_save_section(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('section'); sid text := p->>'id'; a text := btrim(coalesce(p->>'si', '')); b text := btrim(coalesce(p->>'en', '')); it jsonb;
begin
  if p ? 'order' then
    update storebill.sections c set sort = o.pos from jsonb_array_elements_text(p->'order') with ordinality o(id, pos) where c.id = o.id;
    return jsonb_build_object('boot', storebill.boot(s, null));
  end if;
  if char_length(a) not between 1 and 40 or char_length(b) not between 1 and 40 then raise exception 'BAD_REQUEST: Enter both names / නම් දෙකම ගහන්න'; end if;
  if jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') > 150 then raise exception 'BAD_REQUEST: Items are not valid'; end if;
  select coalesce(jsonb_agg(z.i order by z.pos), '[]'::jsonb) into it from (select e.i, min(e.pos) pos from jsonb_array_elements_text(p->'items') with ordinality e(i, pos)
    where exists (select 1 from recipe_private.store_items t where t.item_id = e.i) group by e.i) z;
  if not coalesce(sid ~ '^[a-z0-9]{1,20}$', false) then raise exception 'BAD_REQUEST: id is not valid'; end if;
  insert into storebill.sections as t (id, si, en, items, sort) values (sid, a, b, it, (select coalesce(max(sort), 0) + 1 from storebill.sections))
    on conflict (id) do update set si = excluded.si, en = excluded.en, items = excluded.items, active = true;
  perform storebill.note(s, 'section', sid, 'Section saved: ' || a || ' / ' || b, it);
  return jsonb_build_object('boot', storebill.boot(s, null));
end $$;
create or replace function public.sb_delete_section(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('section');
begin
  if (select count(*) from storebill.sections where active and id <> p->>'id') = 0 then raise exception 'BAD_REQUEST: Keep at least one section / එක සෙක්ෂන් එකක්වත් තියෙන්න ඕනේ'; end if;
  update storebill.sections set active = false where id = p->>'id';   -- old bills and reports keep its name
  perform storebill.note(s, 'section', p->>'id', 'Section deleted: ' || (p->>'id'));
  return jsonb_build_object('boot', storebill.boot(s, null));
end $$;

-- Admin: add a person whose sign-in exists ({username, name, role, perms}) or change one ({id, name, role, perms, active})
create or replace function public.sb_save_user(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('admin'); t storebill.staff; un text := lower(btrim(coalesce(p->>'username', ''))); nm text := btrim(coalesce(p->>'name', '')); ro text := p->>'role';
  pr text[]; base text; uid uuid := case when p ? 'id' then storebill.uid(p, 'id') end; act boolean := coalesce((p->>'active')::boolean, true);
begin
  perform pg_advisory_xact_lock(771122);
  if char_length(nm) not between 1 and 60 then raise exception 'BAD_REQUEST: Enter the name / නම ගහන්න'; end if;
  if not coalesce(ro in ('ADMIN','MANAGER','CASHIER'), false) then raise exception 'BAD_REQUEST: Choose the role'; end if;
  select coalesce(array_agg(distinct x), '{}') into pr from jsonb_array_elements_text(coalesce(p->'perms', '[]'::jsonb)) x where x in ('make','change','preset','report','section');
  if uid is null then
    if un !~ '^[a-z0-9._-]{3,30}$' then raise exception 'BAD_REQUEST: Username: 3 to 30 letters or numbers, no spaces'; end if;
    select email_base into base from storebill.meta;
    select u.id into uid from auth.users u where lower(u.email) = split_part(base, '@', 1) || '+' || un || '@' || split_part(base, '@', 2);
    if uid is null then raise exception 'NOT_FOUND: No sign-in with that username'; end if;
    if exists (select 1 from storebill.staff where user_id = uid) then raise exception 'CONFLICT: % is already in the list / දැනටමත් ලිස්ට් එකේ ඉන්නවා', un; end if;
    insert into storebill.staff (user_id, username, full_name, role, perms) values (uid, un, nm, ro, pr);
    perform storebill.note(s, 'user', un, 'User added: ' || nm || ' (' || ro || ')', to_jsonb(pr));
  else
    select * into t from storebill.staff where user_id = uid for update;
    if t.user_id is null then raise exception 'NOT_FOUND: User not found'; end if;
    if t.role = 'ADMIN' and t.active and (ro <> 'ADMIN' or not act) and (select count(*) from storebill.staff where role = 'ADMIN' and active) < 2 then
      raise exception 'BAD_REQUEST: Keep at least one Admin / එක Admin කෙනෙක්වත් ඉන්න ඕනේ'; end if;
    update storebill.staff set full_name = nm, role = ro, perms = pr, active = act where user_id = uid;
    perform storebill.note(s, 'user', t.username, 'User changed: ' || nm || ' (' || ro || case when act then '' else ', off' end || ')', jsonb_build_object('before', to_jsonb(t), 'perms', pr));
    if uid = s.user_id then s := storebill.me(); end if;
  end if;
  return jsonb_build_object('boot', storebill.boot(s, null));
end $$;
create or replace function public.sb_remove_user(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('admin'); uid uuid := storebill.uid(p, 'id'); t storebill.staff;
begin
  if uid = s.user_id then raise exception 'BAD_REQUEST: You cannot remove yourself / ඔයාවම අයින් කරන්න බැහැ'; end if;
  delete from storebill.staff where user_id = uid returning * into t;   -- their bills stay, with their name
  if t.user_id is not null then
    perform storebill.note(s, 'user', t.username, 'User removed: ' || t.full_name);
    -- a sign-in made by this app and used nowhere else goes too, so the username is free again
    begin delete from auth.users u where u.id = uid and u.raw_user_meta_data->>'store_bill' = 'true' and not exists (select 1 from nm.staff n where n.user_id = u.id);
    exception when others then null; end;
  end if;
  return jsonb_build_object('boot', storebill.boot(s, null));
end $$;
create or replace function public.sb_set_password(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('admin'); uid uuid := storebill.uid(p, 'id'); pw text := coalesce(p->>'password', '');
begin
  if length(pw) not between 6 and 72 then raise exception 'BAD_REQUEST: Password: at least 6 characters / අකුරු 6ක්වත් ඕනේ'; end if;
  if not exists (select 1 from storebill.staff where user_id = uid) then raise exception 'NOT_FOUND: User not found'; end if;
  update auth.users set encrypted_password = extensions.crypt(pw, extensions.gen_salt('bf')), updated_at = now() where id = uid and raw_user_meta_data->>'store_bill' = 'true';
  if not found then raise exception 'BAD_REQUEST: This sign-in is shared with the Stock app. Change the password there / Password එක Stock ඇප් එකෙන් වෙනස් කරන්න'; end if;
  perform storebill.note(s, 'user', uid::text, 'Password changed by the Admin');
  return jsonb_build_object('ok', true);
end $$;

-- Admin: clear every bill (trial period). The bills are kept in archived_bills; sections, presets and users stay.
create or replace function public.sb_reset(p jsonb) returns jsonb language plpgsql security definer set search_path to '' as $$
declare s storebill.staff := storebill.need('admin'); rid uuid := storebill.uid(p, 'request_id'); c int;
begin
  if p->>'confirm' is distinct from 'RESET' or rid is null then raise exception 'BAD_REQUEST: Type RESET'; end if;
  lock table storebill.bills in exclusive mode;
  if not exists (select 1 from storebill.resets where request_id = rid) then
    select count(*) into c from storebill.bills;
    insert into storebill.resets (request_id, by_name, n, at) values (rid, s.full_name, c, clock_timestamp());
    insert into storebill.archived_bills (reset_id, id, request_id, bill) select rid, b.id, b.request_id, to_jsonb(b) from storebill.bills b;
    delete from storebill.bills where id is not null;
    perform storebill.note(s, 'reset', null, 'Master reset: ' || c || ' bills cleared (kept in archived_bills)');
  end if;
  return jsonb_build_object('boot', storebill.boot(s, null));
end $$;

-- ---------------------------------------------------------------- Main Stores scan
create or replace function storebill.main_json(b storebill.bills) returns jsonb language sql stable set search_path to '' as $$
  select jsonb_build_object('bill_no', b.id, 'day', b.day, 'version', b.version, 'app', 'Store Bill',
    'note', 'Restaurant: ' || (select string_agg(z.en, ', ' order by z.pos) from (select v->>'secEn' en, min(pos) pos from jsonb_array_elements(b.lines) with ordinality e(v, pos) group by 1) z) || case when b.note = '' then '' else ' · ' || b.note end,
    'made_by', b.ordered_by || case when b.user_name <> b.ordered_by then ' (' || b.user_name || ')' else '' end, 'made_at', storebill.lk(b.made_at),
    'items', (select jsonb_agg(jsonb_build_object('line', e.pos, 'name', coalesce(nullif(e.v->>'si', ''), e.v->>'en') || ' · ' || (e.v->>'secSi'), 'unit', e.v->>'unit', 'requested', e.v->'qty', 'recipe', null, 'sid', e.v->'sid') order by e.pos)
                from jsonb_array_elements(b.lines) with ordinality e(v, pos)),
    'status', case when b.issued_at is null then 'WAITING' else 'ISSUED' end,
    'issued', case when b.issued_at is null then null else (select jsonb_agg(jsonb_build_object('line', e.pos, 'name', e.v->>'si', 'unit', e.v->>'unit', 'requested', e.v->'qty', 'qty', e.v->'issued') order by e.pos) from jsonb_array_elements(b.lines) with ordinality e(v, pos)) end,
    'issued_by', b.issued_by, 'issued_at', storebill.lk(b.issued_at)) $$;

-- null = not a Store Bill bill (the Snacks function then answers as before)
create or replace function storebill.main_bill(code text) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare b storebill.bills;
begin
  select * into b from storebill.bills where id = code;
  if b.id is null then
    if exists (select 1 from storebill.archived_bills a where a.id = code) then raise exception 'Bill not found (cleared by the master reset)' using errcode = 'P0002'; end if;
    return null;
  end if;
  if b.deleted_at is not null then raise exception 'Bill not found (deleted in Store Bill)' using errcode = 'P0002'; end if;
  return storebill.main_json(b);
end $$;

create or replace function storebill.main_issue(code text, given jsonb, keeper text, key text) returns jsonb language plpgsql security definer set search_path to '' as $$
declare b storebill.bills; it jsonb; n int; q numeric; L jsonb; ln jsonb; f text; v text; seen int[] := '{}';
begin
  select * into b from storebill.bills where id = code for update;
  if b.id is null then return null; end if;
  if b.issued_at is not null then
    if b.issue_key = key then return storebill.main_json(b) || jsonb_build_object('duplicate', true); end if;
    raise exception 'Bill % was already issued by % at %', b.id, b.issued_by, storebill.lk(b.issued_at) using errcode = '23505';
  end if;
  if jsonb_typeof(given) is distinct from 'array' or jsonb_array_length(given) = 0 then raise exception 'Nothing issued' using errcode = '22023'; end if;
  select jsonb_agg(x || '{"issued": 0}'::jsonb order by pos) into L from jsonb_array_elements(b.lines) with ordinality e(x, pos);
  for it in select value from jsonb_array_elements(given) loop
    n := (it->>'line')::int; ln := L->(n - 1);
    if n is null or n < 1 or ln is null or n = any(seen) then raise exception 'Line % is not on bill %', n, b.id using errcode = '22023'; end if;
    seen := seen || n;
    if jsonb_typeof(it->'qty') is distinct from 'number' or (it->>'qty')::numeric not between 0 and 1000000 then raise exception 'Issued quantity for % is not valid', ln->>'en' using errcode = '22023'; end if;
    q := (it->>'qty')::numeric; ln := ln || jsonb_build_object('issued', trim_scale(q));
    foreach f in array array['mfg','exp','batch','remarks'] loop   -- what the storekeeper typed about the pack
      if jsonb_typeof(it->f) is distinct from 'string' then continue; end if;
      v := btrim(it->>f); if v <> '' then ln := ln || jsonb_build_object(f, left(v, 200)); end if;
    end loop;
    L := jsonb_set(L, array[(n - 1)::text], ln);
  end loop;
  update storebill.bills set lines = L, issued_by = left(btrim(keeper), 80), issued_at = now(), issue_key = key,
         deleted_at = null   -- the goods did leave the store, so a bill deleted at the same moment counts again
   where id = b.id returning * into b;
  insert into storebill.log (who, kind, ref, summary, detail) values ('Main Stores: ' || b.issued_by, 'issue', b.id, 'Issued by Main Stores: ' || b.id, L);
  return storebill.main_json(b);
end $$;

-- ---------------------------------------------------------------- who may call what
revoke all on all functions in schema storebill from public, anon, authenticated;
do $$ declare f record; begin
  for f in select p.oid::regprocedure g from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'sb\_%' loop
    execute format('revoke all on function %s from public, anon', f.g); execute format('grant execute on function %s to authenticated', f.g);
  end loop; end $$;

-- Put the look-up into the two functions Main Stores already calls. Only one step is added; the rest stays exactly as it is.
do $link$
declare d text; a text; j text;
begin
  select pg_get_functiondef('public.snacks_store_bill(text,text)'::regprocedure) into d;
  if d not like '%storebill.main\_bill%' then
    a := '  if s.id is null then raise exception ''Bill not found (not synced yet?)'' using errcode = ''P0002''; end if;';
    if (length(d) - length(replace(d, a, ''))) <> length(a) then raise exception 'snacks_store_bill is not as expected; nothing was changed'; end if;
    j := '  if s.id is null then declare r jsonb := storebill.main_bill(upper(btrim(bill_code))); begin if r is not null then return r; end if; end; end if;   -- a Store Bill (restaurant) bill' || chr(10);
    execute replace(d, a, j || a);
  end if;
  select pg_get_functiondef('public.snacks_store_bill_issue(text,text,jsonb,text,text)'::regprocedure) into d;
  if d not like '%storebill.main\_issue%' then
    a := '  if s.id is null then raise exception ''Bill not found'' using errcode = ''P0002''; end if;';
    if (length(d) - length(replace(d, a, ''))) <> length(a) then raise exception 'snacks_store_bill_issue is not as expected; nothing was changed'; end if;
    j := '  if s.id is null then declare r jsonb := storebill.main_issue(upper(btrim(bill_code)), issued, storekeeper, issue_key); begin if r is not null then return r; end if; end; end if;   -- a Store Bill (restaurant) bill' || chr(10);
    execute replace(d, a, j || a);
  end if;
end $link$;
