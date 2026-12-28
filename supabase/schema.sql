-- Plates schema
--
-- Lives inside the *recipes* Supabase project. Nothing in this file may touch
-- public.* — that is the recipes app, used by a third person. See CLAUDE.md.
--
-- After applying, the `plates` schema must be added to the exposed-schemas list
-- in Project Settings → API, or PostgREST will not serve any of it.

create schema if not exists plates;

-- ============================================================================
-- Membership
-- ============================================================================
-- Deliberately mirrors public.is_editor() / public.is_admin(). Plates policies
-- must never reference public.allowed_emails, and vice versa: that separation is
-- what keeps Plates invisible to the recipes app's third member.

create table if not exists plates.members (
  email        text primary key,
  display_name text,
  weight_unit  text    not null default 'lb' check (weight_unit in ('lb','kg')),
  is_admin     boolean not null default false,
  created_at   timestamptz not null default now()
);

create or replace function plates.is_member() returns boolean
  language sql security definer stable set search_path = ''
as $$
  select exists (
    select 1 from plates.members
    where lower(email) = lower(coalesce(auth.email(), ''))
  );
$$;

create or replace function plates.is_admin() returns boolean
  language sql security definer stable set search_path = ''
as $$
  select exists (
    select 1 from plates.members
    where lower(email) = lower(coalesce(auth.email(), '')) and is_admin
  );
$$;

-- Opt-in mutual visibility. A grant is one-directional; both rows exist when two
-- people can see each other.
create table if not exists plates.share_grants (
  grantor_email text not null,
  grantee_email text not null,
  created_at    timestamptz not null default now(),
  primary key (grantor_email, grantee_email)
);

create or replace function plates.is_owner(row_owner text) returns boolean
  language sql stable set search_path = ''
as $$
  select lower(coalesce(row_owner, '')) = lower(coalesce(auth.email(), ''));
$$;

-- Readable if you own it, or its owner has granted you access.
create or replace function plates.can_read(row_owner text) returns boolean
  language sql security definer stable set search_path = ''
as $$
  select plates.is_member() and (
    lower(coalesce(row_owner, '')) = lower(coalesce(auth.email(), ''))
    or exists (
      select 1 from plates.share_grants g
      where lower(g.grantor_email) = lower(coalesce(row_owner, ''))
        and lower(g.grantee_email) = lower(coalesce(auth.email(), ''))
    )
  );
$$;

-- ============================================================================
-- Food
-- ============================================================================
-- owner_email null means a shared lookup-cache row: a product one person scanned
-- becomes available to the other. All macro values are per serving.

create table if not exists plates.foods (
  id            uuid primary key default gen_random_uuid(),
  owner_email   text default auth.email(),
  barcode       text,
  name          text not null,
  brand         text,
  serving_qty   numeric not null default 100,
  serving_unit  text    not null default 'g',
  -- How much you normally eat, which is NOT the basis the macros are stored
  -- against. OFF publishes nutriments per 100 g for most products but also
  -- publishes the label serving; serving_qty has to stay consistent with the
  -- macros, so the serving gets its own column. Null falls back to serving_qty.
  default_qty   numeric,
  -- What one serving physically measures, in its own unit — 170 g of yoghurt,
  -- 355 ml of soda. `serving_unit` is usually the word 'serving' and says
  -- nothing about size, so this is the only thing that makes servings and a
  -- weight interconvertible. Null where the source never published it.
  serving_size      numeric,
  serving_size_unit text,
  calories      numeric,
  protein_g     numeric,
  carbs_g       numeric,
  fat_g         numeric,
  fiber_g       numeric,
  sodium_mg     numeric,
  -- The rest of a nutrition label. Nullable because a product that never
  -- published its potassium has unknown potassium, which is not zero and has
  -- to print as a blank.
  saturated_fat_g numeric,
  trans_fat_g     numeric,
  cholesterol_mg  numeric,
  sugars_g        numeric,
  added_sugars_g  numeric,
  vitamin_d_mcg   numeric,
  calcium_mg      numeric,
  iron_mg         numeric,
  potassium_mg    numeric,
  -- Optional on a label, so null even more often than the four above.
  vitamin_a_mcg   numeric,
  vitamin_c_mg    numeric,
  vitamin_b12_mcg numeric,
  magnesium_mg    numeric,
  zinc_mg         numeric,
  source        text check (source in ('off','usda','fatsecret','manual','label_photo')),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz
);

-- Macro columns here are a SNAPSHOT taken at log time, not a live reference.
-- food_id and recipe_id are provenance only — this is what makes it safe to
-- point at public.recipes, which a third person can edit at any time.
create table if not exists plates.food_log (
  id           uuid primary key default gen_random_uuid(),
  owner_email  text not null default auth.email(),
  logged_at    timestamptz not null default now(),
  meal_slot    text check (meal_slot in ('breakfast','lunch','dinner','snack')),
  food_id      uuid   references plates.foods(id) on delete set null,
  recipe_id    bigint,                      -- public.recipes(id), intentionally not an FK
  description  text not null,
  quantity     numeric not null,
  unit         text    not null,
  calories     numeric,
  protein_g    numeric,
  carbs_g      numeric,
  fat_g        numeric,
  fiber_g      numeric,
  sodium_mg    numeric,
  -- The rest of a nutrition label. Nullable because a product that never
  -- published its potassium has unknown potassium, which is not zero and has
  -- to print as a blank.
  saturated_fat_g numeric,
  trans_fat_g     numeric,
  cholesterol_mg  numeric,
  sugars_g        numeric,
  added_sugars_g  numeric,
  vitamin_d_mcg   numeric,
  calcium_mg      numeric,
  iron_mg         numeric,
  potassium_mg    numeric,
  -- Optional on a label, so null even more often than the four above.
  vitamin_a_mcg   numeric,
  vitamin_c_mg    numeric,
  vitamin_b12_mcg numeric,
  magnesium_mg    numeric,
  zinc_mg         numeric,
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz
);

create table if not exists plates.weight_log (
  id          uuid primary key default gen_random_uuid(),
  owner_email text not null default auth.email(),
  measured_at timestamptz not null default now(),
  weight_lb   numeric not null,
  note        text,
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

-- One-tap "my usual breakfast". Items are denormalised on purpose: a combo is a
-- shortcut, not a relationship worth maintaining.
create table if not exists plates.meal_combos (
  id          uuid primary key default gen_random_uuid(),
  owner_email text not null default auth.email(),
  name        text not null,
  items       jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

-- Targets, as dated phases rather than columns on members. A bulk and a cut
-- carry different calories, macros and goal weight, so overwriting one set of
-- columns would destroy the history of what you were actually aiming for.
-- The current goal is the latest row whose window contains today.
create table if not exists plates.goals (
  id               uuid primary key default gen_random_uuid(),
  owner_email      text not null default auth.email(),
  phase            text check (phase in ('bulk','cut','maintain')),
  starts_on        date not null default current_date,
  ends_on          date,                     -- null = still current
  calorie_target   numeric,
  protein_target_g numeric,
  carbs_target_g   numeric,
  fat_target_g     numeric,
  target_weight_lb numeric,
  notes            text,
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz
);

-- A saved day, for meal prep. Entries are snapshotted exactly like food_log:
-- applying a template months from now must not depend on the food still
-- existing or still carrying the same macros.
create table if not exists plates.day_templates (
  id          uuid primary key default gen_random_uuid(),
  owner_email text not null default auth.email(),
  name        text not null,
  items       jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

-- ============================================================================
-- Workouts
-- ============================================================================
-- owner_email null means a row from the shared Free Exercise DB import.

create table if not exists plates.exercises (
  id                uuid primary key default gen_random_uuid(),
  owner_email       text default auth.email(),
  name              text not null,
  primary_muscle    text,
  secondary_muscles text[] not null default '{}',
  equipment         text,
  category          text,
  instructions      jsonb  not null default '[]'::jsonb,
  image_urls        text[] not null default '{}',
  external_id       text,
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz
);

create table if not exists plates.routines (
  id          uuid primary key default gen_random_uuid(),
  owner_email text not null default auth.email(),
  name        text not null,
  notes       text,
  -- Display order on the Train screen. Alphabetical is not the order anyone
  -- trains in: a split is a sequence, and the next day's routine should be the
  -- next one down.
  position    integer not null default 0,
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create table if not exists plates.routine_exercises (
  id               uuid primary key default gen_random_uuid(),
  owner_email      text not null default auth.email(),
  routine_id       uuid not null references plates.routines(id) on delete cascade,
  exercise_id      uuid references plates.exercises(id) on delete set null,
  position         integer not null default 0,
  target_sets      integer,
  target_reps      text,
  target_weight_lb numeric,
  rest_seconds     integer,
  notes            text,
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz
);

create table if not exists plates.sessions (
  id          uuid primary key default gen_random_uuid(),
  owner_email text not null default auth.email(),
  routine_id  uuid references plates.routines(id) on delete set null,
  name        text,
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  notes       text,
  -- When the "you left this running" reminder was last pushed for this session.
  -- Stops the cron sending the same nudge on every pass.
  idle_notified_at timestamptz,
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

-- Server-side configuration, so nothing has to be pasted into a dashboard.
--
-- Three values live here, separated by `is_public`:
--   vapid_public_key   — public by definition; the browser needs it to subscribe
--   vapid_private_key  — signs push requests; must never leave the server
--   cron_secret        — proves the scheduler is the caller
--
-- The keypair is generated by the notify-idle-workouts function on the first run
-- that finds none. That is deliberate: the first version of this had the keys
-- generated locally and set as function secrets by hand, and the only copy of
-- the private half was lost with a temp file, which silently made every existing
-- subscription undeliverable.
--
-- Members can read public rows and nothing else. There is no insert or update
-- policy at all, which is a deny — the function reaches this with the service
-- role, which bypasses RLS.
create table if not exists plates.app_config (
  key        text primary key,
  value      text not null,
  is_public  boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Web Push endpoints, one row per browser that opted in to idle reminders.
--
-- The one table that is NOT synced to IndexedDB: a subscription belongs to a
-- single installed browser and is meaningless on any other device, so there is
-- nothing to sync and nothing worth having offline.
--
-- An endpoint is a capability to send someone a notification, so the policy is
-- scoped to the owner as well as to membership.
create table if not exists plates.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  owner_email text not null default auth.email(),
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  -- Set when a push comes back 404/410: the browser dropped the subscription
  -- and the endpoint must not be retried forever.
  failed_at   timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- exercise_name is snapshotted for the same reason food_log snapshots macros:
-- renaming or deleting a custom exercise must not corrupt training history.
create table if not exists plates.session_sets (
  id            uuid primary key default gen_random_uuid(),
  owner_email   text not null default auth.email(),
  session_id    uuid not null references plates.sessions(id) on delete cascade,
  exercise_id   uuid references plates.exercises(id) on delete set null,
  exercise_name text not null,
  set_index     integer not null default 0,
  weight_lb     numeric,
  reps          integer,
  rpe           numeric,
  is_warmup     boolean not null default false,
  completed_at  timestamptz,
  -- Cardio: a run is an exercise card like any other, but a set of it records a
  -- distance and a time rather than a load and reps. Null for lifting, exactly as
  -- weight_lb and reps are null for cardio — nothing is crammed into a column
  -- that means something else. Metres and seconds are the stored truth, so pace
  -- is a plain division and no stored distance is ambiguous; the inputs and
  -- labels are miles and minutes, the same split as weight_lb being stored in lb.
  distance_m    numeric,
  duration_s    integer,
  -- Stamped on sets left behind when the exercise was replaced mid-workout.
  -- They still count for volume, history and records — you lifted them — but
  -- "update the routine from this session" leaves the card out, because a
  -- replace means you switched away from it deliberately.
  replaced_at   timestamptz,
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz
);

-- ============================================================================
-- Indexes
-- ============================================================================

create index if not exists food_log_owner_time_idx  on plates.food_log     (owner_email, logged_at desc);
create index if not exists food_log_food_idx        on plates.food_log     (food_id);
create index if not exists foods_barcode_idx        on plates.foods        (barcode) where barcode is not null;
create index if not exists foods_owner_idx          on plates.foods        (owner_email);
create index if not exists weight_owner_time_idx    on plates.weight_log   (owner_email, measured_at desc);
create index if not exists goals_owner_start_idx    on plates.goals        (owner_email, starts_on desc);
create index if not exists day_templates_owner_idx  on plates.day_templates (owner_email);
create index if not exists sessions_owner_time_idx  on plates.sessions     (owner_email, started_at desc);
create index if not exists session_sets_session_idx on plates.session_sets (session_id);
create index if not exists routine_ex_routine_idx   on plates.routine_exercises (routine_id);
create index if not exists push_subs_owner_idx       on plates.push_subscriptions (owner_email);
create index if not exists exercises_name_idx       on plates.exercises    (lower(name));

-- Sync pulls everything changed since the last cursor.
create index if not exists food_log_sync_idx     on plates.food_log     (updated_at);
create index if not exists goals_sync_idx        on plates.goals        (updated_at);
create index if not exists day_templates_sync_idx on plates.day_templates (updated_at);
create index if not exists foods_sync_idx        on plates.foods        (updated_at);
create index if not exists session_sets_sync_idx on plates.session_sets (updated_at);

-- ============================================================================
-- Row level security
-- ============================================================================
-- Read: own rows, plus rows whose owner granted you access.
-- Write: own rows only.
-- Shared reference rows (owner_email null) are readable and writable by any
-- member — that is the barcode cache and the imported exercise library.

alter table plates.members           enable row level security;
alter table plates.share_grants      enable row level security;
alter table plates.foods             enable row level security;
alter table plates.food_log          enable row level security;
alter table plates.weight_log        enable row level security;
alter table plates.meal_combos       enable row level security;
alter table plates.goals             enable row level security;
alter table plates.day_templates     enable row level security;
alter table plates.exercises         enable row level security;
alter table plates.routines          enable row level security;
alter table plates.routine_exercises enable row level security;
alter table plates.sessions          enable row level security;
alter table plates.session_sets      enable row level security;
alter table plates.push_subscriptions enable row level security;
alter table plates.app_config        enable row level security;

-- Postgres has no CREATE POLICY IF NOT EXISTS, so every policy is dropped first.
-- That keeps this file re-runnable as the source of truth.

-- members: everyone in the club can see who else is in it; only admins edit.
drop policy if exists members_read         on plates.members;
drop policy if exists members_self         on plates.members;
drop policy if exists members_admin_insert on plates.members;
drop policy if exists members_admin_delete on plates.members;

create policy members_read   on plates.members for select using (plates.is_member());
create policy members_self   on plates.members for update
  using (plates.is_owner(email)) with check (plates.is_owner(email));
create policy members_admin_insert on plates.members for insert with check (plates.is_admin());
create policy members_admin_delete on plates.members for delete using (plates.is_admin());

-- share_grants: you can see and manage grants you are party to.
drop policy if exists grants_read   on plates.share_grants;
drop policy if exists grants_insert on plates.share_grants;
drop policy if exists grants_delete on plates.share_grants;

create policy grants_read on plates.share_grants for select
  using (plates.is_member() and (plates.is_owner(grantor_email) or plates.is_owner(grantee_email)));
-- Members only, as reading is (2026-12-07). A grant from someone off the list
-- exposed nothing, since reading anything needs membership, but it still
-- showed in a member's sharing list as someone sharing with them.
create policy grants_insert on plates.share_grants for insert
  with check (plates.is_member() and plates.is_owner(grantor_email));
create policy grants_delete on plates.share_grants for delete
  using (plates.is_member() and (plates.is_owner(grantor_email) or plates.is_owner(grantee_email)));

-- Owner-scoped tables. Same three policies each.
do $$
declare t text;
begin
  foreach t in array array[
    'food_log','weight_log','meal_combos','goals','day_templates',
    'routines','routine_exercises','sessions','session_sets'
  ] loop
    execute format('drop policy if exists %1$s_read   on plates.%1$I', t);
    execute format('drop policy if exists %1$s_write  on plates.%1$I', t);
    execute format('drop policy if exists %1$s_update on plates.%1$I', t);
    execute format('drop policy if exists %1$s_delete on plates.%1$I', t);
    execute format(
      'create policy %1$s_read on plates.%1$I for select using (plates.can_read(owner_email))', t);
    execute format(
      'create policy %1$s_write on plates.%1$I for insert with check (plates.is_member() and plates.is_owner(owner_email))', t);
    execute format(
      'create policy %1$s_update on plates.%1$I for update using (plates.is_owner(owner_email)) with check (plates.is_owner(owner_email))', t);
    execute format(
      'create policy %1$s_delete on plates.%1$I for delete using (plates.is_owner(owner_email))', t);
  end loop;
end $$;

-- app_config: public rows readable by members; everything else server-only.
drop policy if exists app_config_public_read on plates.app_config;

create policy app_config_public_read on plates.app_config
  for select using (is_public and plates.is_member());

-- push_subscriptions: strictly your own, not shared.
--
-- Deliberately owner_email = auth.email() rather than can_read(), which the
-- other owner-scoped tables use. can_read() honours share_grants, and while
-- letting someone see your weight log is the point of sharing, letting them see
-- — or delete — the endpoints that can push to your phone is not.
drop policy if exists push_subs_own on plates.push_subscriptions;

create policy push_subs_own on plates.push_subscriptions
  for all
  using (plates.is_member() and owner_email = auth.email())
  with check (plates.is_member() and owner_email = auth.email());

-- Tables with a shared (null-owner) tier.
do $$
declare t text;
begin
  foreach t in array array['foods','exercises'] loop
    execute format('drop policy if exists %1$s_read   on plates.%1$I', t);
    execute format('drop policy if exists %1$s_write  on plates.%1$I', t);
    execute format('drop policy if exists %1$s_update on plates.%1$I', t);
    execute format('drop policy if exists %1$s_delete on plates.%1$I', t);
    execute format(
      'create policy %1$s_read on plates.%1$I for select using ((owner_email is null and plates.is_member()) or plates.can_read(owner_email))', t);
    execute format(
      'create policy %1$s_write on plates.%1$I for insert with check (plates.is_member() and (owner_email is null or plates.is_owner(owner_email)))', t);
    execute format(
      'create policy %1$s_update on plates.%1$I for update using (plates.is_member() and (owner_email is null or plates.is_owner(owner_email))) with check (plates.is_member() and (owner_email is null or plates.is_owner(owner_email)))', t);
    execute format(
      'create policy %1$s_delete on plates.%1$I for delete using (plates.is_owner(owner_email))', t);
  end loop;
end $$;

-- ============================================================================
-- Grants
-- ============================================================================
-- RLS is only half of it: without table privileges PostgREST's role cannot
-- reach these tables at all. anon is deliberately given nothing.

grant usage on schema plates to authenticated;
grant select, insert, update, delete on all tables in schema plates to authenticated;
grant execute on all functions in schema plates to authenticated;

-- Edge Functions come in as service_role, which bypasses RLS but *not* table
-- privileges. Without this the idle-workout function failed on its first read
-- with "permission denied for schema plates", which no amount of configuration
-- would have fixed.
grant usage on schema plates to service_role;
grant select, insert, update, delete on all tables in schema plates to service_role;
grant execute on all functions in schema plates to service_role;

alter default privileges in schema plates
  grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema plates
  grant execute on functions to authenticated;

alter default privileges in schema plates
  grant select, insert, update, delete on tables to service_role;
alter default privileges in schema plates
  grant execute on functions to service_role;

-- ---- progress photos (added 2026-09-02) ---------------------------------------
-- Metadata rows here, the images in the private plates-progress bucket. Same
-- sharing model as weight_log: members read each other via can_read, only the
-- owner writes. The PIN gate in the app is a privacy curtain on the phone
-- screen; this RLS is the actual boundary.

create table plates.progress_photos (
  id uuid primary key,
  owner_email text not null,
  taken_on date not null,
  pose text,
  note text,
  object_path text not null,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index progress_photos_updated_at on plates.progress_photos (updated_at);

alter table plates.progress_photos enable row level security;

create policy progress_photos_read on plates.progress_photos
  for select using (plates.can_read(owner_email));
create policy progress_photos_write on plates.progress_photos
  for insert with check (plates.is_member() and plates.is_owner(owner_email));
create policy progress_photos_update on plates.progress_photos
  for update using (plates.is_owner(owner_email)) with check (plates.is_owner(owner_email));
create policy progress_photos_delete on plates.progress_photos
  for delete using (plates.is_owner(owner_email));

-- One note per person per exercise. Notes used to sit on the shared exercise
-- row, so a cue one member wrote showed on the other's card too. Same sharing
-- model as session_sets: members read each other via can_read, only the owner
-- writes. exercises.notes is no longer read.

create table plates.exercise_notes (
  id          uuid primary key,
  owner_email text not null,
  exercise_id uuid not null references plates.exercises(id) on delete cascade,
  notes       text,
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create unique index exercise_notes_owner_exercise on plates.exercise_notes (owner_email, exercise_id);
create index exercise_notes_updated_at on plates.exercise_notes (updated_at);

alter table plates.exercise_notes enable row level security;

create policy exercise_notes_read on plates.exercise_notes
  for select using (plates.can_read(owner_email));
create policy exercise_notes_write on plates.exercise_notes
  for insert with check (plates.is_member() and plates.is_owner(owner_email));
create policy exercise_notes_update on plates.exercise_notes
  for update using (plates.is_owner(owner_email)) with check (plates.is_owner(owner_email));
create policy exercise_notes_delete on plates.exercise_notes
  for delete using (plates.is_owner(owner_email));

-- The unlock PIN, hashed client-side (sha256 of email:pin). Four digits is
-- brute-forceable by anyone who can read the hash — it is deliberately a
-- curtain, not cryptography.
alter table plates.members add column photo_pin_hash text;

-- Private bucket. 5MB cap is generous: the app downscales to ~1600px JPEG
-- (~300KB) before upload.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('plates-progress', 'plates-progress', false, 5242880,
        array['image/jpeg','image/webp','image/png'])
on conflict (id) do nothing;

-- Objects follow their metadata rows instead of bare membership: readable only
-- if you can read the photo's row, deletable only by its owner. Insert stays
-- member-gated because the upload deliberately precedes the row (a row must
-- never point at nothing). The row lookup ignores deleted_at on purpose: a
-- tombstoned photo whose best-effort object removal failed can still be
-- cleaned up by its owner.
create policy plates_progress_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'plates-progress'
    and exists (
      select 1 from plates.progress_photos pp
      where pp.object_path = storage.objects.name
        and plates.can_read(pp.owner_email)
    )
  );
create policy plates_progress_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'plates-progress' and plates.is_member());
create policy plates_progress_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'plates-progress'
    and exists (
      select 1 from plates.progress_photos pp
      where pp.object_path = storage.objects.name
        and plates.is_owner(pp.owner_email)
    )
  );

-- ---- day marks (added 2026-10-02) ----------------------------------------------
-- A reviewed logging day: complete days are the only ones averages trust. Both
-- answers are stored — "incomplete" must not be re-asked forever; no row means
-- the day was never reviewed. Same sharing model as weight_log.

create table plates.day_marks (
  id uuid primary key,
  owner_email text not null,
  day date not null,
  complete boolean not null,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index day_marks_updated_at on plates.day_marks (updated_at);

alter table plates.day_marks enable row level security;

create policy day_marks_read on plates.day_marks
  for select using (plates.can_read(owner_email));
create policy day_marks_write on plates.day_marks
  for insert with check (plates.is_member() and plates.is_owner(owner_email));
create policy day_marks_update on plates.day_marks
  for update using (plates.is_owner(owner_email)) with check (plates.is_owner(owner_email));
create policy day_marks_delete on plates.day_marks
  for delete using (plates.is_owner(owner_email));

-- ---- exercise motion clips (added 2026-10-13) ----------------------------------
-- Looping demonstrations cut from Hevy's exercise animations; see docs/js/motion.js.
-- They are Hevy's artwork, so they live here, readable by members only, and never
-- in the public repo. Every member can watch them; only an admin adds or replaces
-- them. 2MB cap: a clip is one loop at 540px, 40-520KB.
-- Since 2026-12-01 it also holds thumbs.json, a 128px still of every clip in one
-- file, which the exercise lists use as their pictures.
-- And `<slug>.gv.mp4`: Gym visual's animations, 180px with their credit, for the
-- few exercises Hevy has none for.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('plates-exercise-motion', 'plates-exercise-motion', false, 2097152, array['video/mp4', 'application/json'])
on conflict (id) do update set allowed_mime_types = excluded.allowed_mime_types;

create policy plates_motion_read on storage.objects
  for select to authenticated
  using (bucket_id = 'plates-exercise-motion' and plates.is_member());
create policy plates_motion_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'plates-exercise-motion' and plates.is_admin());
create policy plates_motion_update on storage.objects
  for update to authenticated
  using (bucket_id = 'plates-exercise-motion' and plates.is_admin())
  with check (bucket_id = 'plates-exercise-motion' and plates.is_admin());
create policy plates_motion_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'plates-exercise-motion' and plates.is_admin());

-- ---- evening check-in (added 2026-10-13) ----------------------------------------
-- notify-evening nudges at 8:30pm local, only when the day's food log looks
-- unfinished. Opt-in per account, like morning_quotes. (notification_prefs
-- itself was created live before this file tracked it; only the new column is
-- recorded here.)

alter table plates.notification_prefs
  add column if not exists evening_nudge boolean not null default false;

-- ---- strength standards (added 2026-10-13) --------------------------------------
-- Which set of lifting standards to rank a member's lifts against. Null until
-- they choose: the app asks rather than assumes. Set by the member themselves
-- through members_self.
alter table plates.members add column if not exists sex text check (sex in ('male', 'female'));

-- ---- members can only edit their own settings (added 2026-10-14) ---------------
-- members_self lets a member update their own row, and the table-wide UPDATE
-- grant let that update reach every column — so any member could set is_admin
-- on themselves (and with it add members and replace exercise clips), or change
-- their own email out from under every row keyed to it. Policies filter rows,
-- not columns; a column grant is what limits the columns. These four are the
-- only ones the app writes on a member's own row. Admin powers come from
-- is_admin, set by hand in SQL, never through the API.
revoke update on plates.members from authenticated, anon;
grant update (display_name, weight_unit, photo_pin_hash, sex) on plates.members to authenticated;

-- ---- watch pairing (added 2026-10-14) -------------------------------------------
-- A watch can't do the Google sign-in, so the phone vouches for it: Settings →
-- Pair a watch makes a one-time 8-digit code, the watch types it, and the
-- watch-pair function trades it for a session of the watch's own. Only the
-- function (service role) touches this table — RLS on with no policies, and no
-- grants, so the API serves nothing from it to anyone. Codes are stored hashed,
-- live five minutes, work once, and every wrong guess counts against every
-- live code so guessing burns them out.
create table if not exists plates.watch_pairings (
  id              uuid primary key default gen_random_uuid(),
  owner_email     text not null,
  code_hash       text not null,
  expires_at      timestamptz not null,
  used_at         timestamptz,
  failed_attempts integer not null default 0,
  created_at      timestamptz not null default now()
);
alter table plates.watch_pairings enable row level security;
revoke all on plates.watch_pairings from anon, authenticated;
create index if not exists watch_pairings_code_hash on plates.watch_pairings (code_hash);

-- ---- reminders (added 2026-10-31) ------------------------------------------------
-- Each member's own push reminders: food ("log lunch"), meds, and the morning
-- and evening ones that used to be fixed-time switches in notification_prefs.
-- One cron job (plates-reminders, every minute) calls notify-reminders, which
-- sends whatever is due in Denver time — so the DST pairs the old jobs needed
-- are gone. Private to the owner: Aana does not see Carter's meds or he hers.
--
-- days uses JS's numbering, 0 = Sunday. quiet_if_logged_min is food only: stay
-- silent when something was logged that many minutes before the reminder,
-- 0 = always fire. morning and evening are one each per member, made by
-- ensure_default_reminders(), and can be moved or switched off but not deleted.
create table if not exists plates.reminders (
  id                  uuid primary key,
  owner_email         text not null default auth.email(),
  kind                text not null check (kind in ('food', 'meds', 'morning', 'evening')),
  label               text not null default '' check (char_length(label) <= 60),
  at_time             time not null,
  days                smallint[] not null default '{0,1,2,3,4,5,6}'
                        check (days <@ '{0,1,2,3,4,5,6}'::smallint[]),
  quiet_if_logged_min smallint check (quiet_if_logged_min between 0 and 720),
  enabled             boolean not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz
);
create unique index if not exists reminders_one_fixed_kind
  on plates.reminders (owner_email, kind) where kind in ('morning', 'evening');
alter table plates.reminders enable row level security;
-- Members add food and meds reminders; the fixed two come from
-- ensure_default_reminders(). Any of their own can be edited, and only kind is
-- off limits (column grant). Deleting is soft, and not for the fixed two.
drop policy if exists reminders_read on plates.reminders;
drop policy if exists reminders_add on plates.reminders;
drop policy if exists reminders_edit on plates.reminders;
create policy reminders_read on plates.reminders for select
  using (plates.is_member() and owner_email = auth.email());
create policy reminders_add on plates.reminders for insert
  with check (plates.is_member() and owner_email = auth.email() and kind in ('food', 'meds'));
create policy reminders_edit on plates.reminders for update
  using (plates.is_member() and owner_email = auth.email())
  with check (plates.is_member() and owner_email = auth.email()
              and (deleted_at is null or kind in ('food', 'meds')));
revoke all on plates.reminders from anon, authenticated;
grant select, insert on plates.reminders to authenticated;
grant update (label, at_time, days, quiet_if_logged_min, enabled, updated_at, deleted_at)
  on plates.reminders to authenticated;

-- What was sent, per reminder per local day, and for meds when it was taken —
-- which makes this the meds log. Written by notify-reminders (service role);
-- members read their own and mark taken through set_reminder_taken(). token_hash
-- lets the notification's Taken button work without a sign-in: the push
-- carries the token, reminder-taken hashes it and finds the row.
create table if not exists plates.reminder_sends (
  reminder_id   uuid not null references plates.reminders (id) on delete cascade,
  owner_email   text not null,
  local_date    date not null,
  sends         smallint not null default 0,
  first_sent_at timestamptz,
  last_sent_at  timestamptz,
  skipped       boolean not null default false,
  taken_at      timestamptz,
  token_hash    text,
  primary key (reminder_id, local_date)
);
create index if not exists reminder_sends_token on plates.reminder_sends (token_hash);
alter table plates.reminder_sends enable row level security;
drop policy if exists reminder_sends_read on plates.reminder_sends;
create policy reminder_sends_read on plates.reminder_sends for select
  using (plates.is_member() and owner_email = auth.email());
revoke all on plates.reminder_sends from anon, authenticated;
grant select on plates.reminder_sends to authenticated;

-- Taken (or not, for a mis-tap) today, from the app. Also before the reminder
-- went off: an early dose leaves a row with sends = 0 and taken_at set, which
-- the function reads as nothing left to send.
create or replace function plates.set_reminder_taken(p_reminder uuid, p_day date, p_taken boolean)
  returns timestamptz
  language plpgsql security definer set search_path = ''
as $$
declare
  stamp timestamptz := case when p_taken then now() end;
begin
  if not plates.is_member() or not exists (
    select 1 from plates.reminders
    where id = p_reminder and owner_email = auth.email() and kind = 'meds'
  ) then
    raise exception 'not your reminder';
  end if;
  insert into plates.reminder_sends (reminder_id, owner_email, local_date, taken_at)
    values (p_reminder, auth.email(), p_day, stamp)
    on conflict (reminder_id, local_date) do update set taken_at = stamp;
  return stamp;
end;
$$;
revoke execute on function plates.set_reminder_taken(uuid, date, boolean) from public, anon;
grant execute on function plates.set_reminder_taken(uuid, date, boolean) to authenticated;

-- The morning and evening reminders, made on first open for anyone without
-- them. Morning keeps its old shape: 6:30, no Sunday.
create or replace function plates.ensure_default_reminders()
  returns void
  language plpgsql security definer set search_path = ''
as $$
begin
  if not plates.is_member() then return; end if;
  insert into plates.reminders (id, owner_email, kind, at_time, days, enabled)
    values (gen_random_uuid(), auth.email(), 'morning', '06:30', '{1,2,3,4,5,6}', false),
           (gen_random_uuid(), auth.email(), 'evening', '20:30', '{0,1,2,3,4,5,6}', false)
    on conflict do nothing;
end;
$$;
revoke execute on function plates.ensure_default_reminders() from public, anon;
grant execute on function plates.ensure_default_reminders() to authenticated;

-- Existing members carry their old switches over.
insert into plates.reminders (id, owner_email, kind, at_time, days, enabled)
  select gen_random_uuid(), m.email, 'morning', '06:30', '{1,2,3,4,5,6}', coalesce(p.morning_quotes, false)
  from plates.members m left join plates.notification_prefs p on p.owner_email = m.email
  on conflict do nothing;
insert into plates.reminders (id, owner_email, kind, at_time, days, enabled)
  select gen_random_uuid(), m.email, 'evening', '20:30', '{0,1,2,3,4,5,6}', coalesce(p.evening_nudge, false)
  from plates.members m left join plates.notification_prefs p on p.owner_email = m.email
  on conflict do nothing;

-- ---- the photo PIN hash is your own (added 2026-11-02) --------------------------
-- members_read shows every member every member row, which is right for names and
-- wrong for the hash: four digits fall to 10,000 guesses offline. Policies filter
-- rows, not columns, so a column grant closes it, and my_photo_pin_hash() hands
-- back only your own. Comes after the schema-wide grant above, which it narrows.
revoke select on plates.members from authenticated, anon;
grant select (email, display_name, weight_unit, is_admin, created_at, sex)
  on plates.members to authenticated;

create or replace function plates.my_photo_pin_hash()
  returns table (email text, photo_pin_hash text)
  language sql security definer stable set search_path = ''
as $$
  select m.email, m.photo_pin_hash from plates.members m
  where plates.is_member() and lower(m.email) = lower(coalesce(auth.email(), ''));
$$;
revoke execute on function plates.my_photo_pin_hash() from public, anon;
grant execute on function plates.my_photo_pin_hash() to authenticated;

-- ---- meal plan, shopping list, Walmart usuals (added 2026-11-05) -----------------
-- One plan for the household. Read like the logs — the owner plus anyone they
-- share with, through can_read() — and written the same way, because either of
-- you ticks things off the same list or fixes a product mapping. A row keeps
-- its owner when the other person edits it. Insert takes the same check as
-- update, not is_owner(): sync writes every change as an upsert, and Postgres
-- holds an upsert to the insert policy even when it lands as an update — so
-- an owner-only insert stopped Aana ticking Carter's list. Deletes are soft,
-- so there is no delete policy.
--
-- meal_plans.meals is [{meal, recipe_id, title, servings, reason}], copied when
-- the plan is accepted: recipes live in public.recipes and may change or go.
-- walmart_items maps an ingredient (its normalised name) to the Walmart item
-- number the add-to-cart link takes, and how many to buy.
create table if not exists plates.meal_plans (
  id          uuid primary key,
  owner_email text not null default auth.email(),
  week_of     date not null,
  meals       jsonb not null default '[]',
  accepted_at timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create table if not exists plates.shopping_items (
  id             uuid primary key,
  owner_email    text not null default auth.email(),
  plan_id        uuid not null,
  ingredient_key text not null,
  label          text not null,
  qty            numeric,
  unit           text,
  recipes        text[] not null default '{}',
  have           boolean not null default false,
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz
);
create index if not exists shopping_items_plan on plates.shopping_items (plan_id);

create table if not exists plates.walmart_items (
  id              uuid primary key,
  owner_email     text not null default auth.email(),
  ingredient_key  text not null,
  walmart_item_id text not null check (walmart_item_id ~ '^[0-9]+$'),
  label           text not null default '',
  default_qty     smallint not null default 1 check (default_qty between 1 and 99),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);

do $$
declare t text;
begin
  foreach t in array array['meal_plans', 'shopping_items', 'walmart_items'] loop
    execute format('alter table plates.%I enable row level security', t);
    execute format('drop policy if exists %1$s_read   on plates.%1$I', t);
    execute format('drop policy if exists %1$s_write  on plates.%1$I', t);
    execute format('drop policy if exists %1$s_update on plates.%1$I', t);
    execute format(
      'create policy %1$s_read on plates.%1$I for select using (plates.can_read(owner_email))', t);
    execute format(
      'create policy %1$s_write on plates.%1$I for insert with check (plates.can_read(owner_email))', t);
    execute format(
      'create policy %1$s_update on plates.%1$I for update using (plates.can_read(owner_email)) with check (plates.can_read(owner_email))', t);
    execute format('revoke all on plates.%I from anon, authenticated', t);
    execute format('grant select, insert, update on plates.%I to authenticated', t);
    execute format('grant select, insert, update, delete on plates.%I to service_role', t);
  end loop;
end $$;

-- ---- Walmart catalog and ingredient weights (added 2026-12-02) --------------------
-- walmart_products is every product either of you has shared to Plates or
-- pasted: the item number the cart link takes, and its name as Walmart gives
-- it, size included ("Great Value Black Beans, 15 oz Can"), which is what the
-- list matches ingredients against and reads the size from.
-- ingredient_measures is what one unit of an ingredient weighs, asked of Gemini
-- once when the built-in reference doesn't know, and kept so it is never asked
-- again. walmart_items now means a product picked by hand for an ingredient,
-- which wins over the catalog's best match; its default_qty is no longer used.
-- shopping_items.buy_qty is a count typed over the worked-out one, on that
-- line only. Same household read/write rules as the plan tables above.
create table if not exists plates.walmart_products (
  id              uuid primary key,
  owner_email     text not null default auth.email(),
  walmart_item_id text not null check (walmart_item_id ~ '^[0-9]+$'),
  name            text not null default '',
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);

create table if not exists plates.ingredient_measures (
  id             uuid primary key,
  owner_email    text not null default auth.email(),
  ingredient_key text not null,
  unit           text not null check (unit in ('cup', 'each', 'clove', 'slice', 'bunch', 'can')),
  grams          numeric not null check (grams > 0 and grams < 100000),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz
);

alter table plates.shopping_items add column if not exists buy_qty smallint
  check (buy_qty between 1 and 99);

do $$
declare t text;
begin
  foreach t in array array['walmart_products', 'ingredient_measures'] loop
    execute format('alter table plates.%I enable row level security', t);
    execute format('drop policy if exists %1$s_read   on plates.%1$I', t);
    execute format('drop policy if exists %1$s_write  on plates.%1$I', t);
    execute format('drop policy if exists %1$s_update on plates.%1$I', t);
    execute format(
      'create policy %1$s_read on plates.%1$I for select using (plates.can_read(owner_email))', t);
    execute format(
      'create policy %1$s_write on plates.%1$I for insert with check (plates.can_read(owner_email))', t);
    execute format(
      'create policy %1$s_update on plates.%1$I for update using (plates.can_read(owner_email)) with check (plates.can_read(owner_email))', t);
    execute format('revoke all on plates.%I from anon, authenticated', t);
    execute format('grant select, insert, update on plates.%I to authenticated', t);
    execute format('grant select, insert, update, delete on plates.%I to service_role', t);
  end loop;
end $$;

-- The products mapped before the catalog existed, so lists find them by name.
insert into plates.walmart_products (id, owner_email, walmart_item_id, name, updated_at)
select gen_random_uuid(), w.owner_email, w.walmart_item_id, w.label, now()
from (
  select distinct on (walmart_item_id) owner_email, walmart_item_id, label
  from plates.walmart_items where deleted_at is null and label <> ''
  order by walmart_item_id, updated_at desc
) w
where not exists (select 1 from plates.walmart_products p where p.walmart_item_id = w.walmart_item_id);

-- ---- containers for weighing a cooked batch (added 2026-12-03) ---------------------
-- The household's pots and dishes with what each weighs empty, so a pot weighed
-- full gives the cooked food's weight (see docs/js/batch.js). Shared between the
-- two of you, with the same read/write rules as the Walmart catalog above.
create table if not exists plates.containers (
  id          uuid primary key,
  owner_email text not null default auth.email(),
  name        text not null check (length(trim(name)) between 1 and 60),
  grams       numeric not null check (grams > 0 and grams < 50000),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
alter table plates.containers enable row level security;
drop policy if exists containers_read on plates.containers;
drop policy if exists containers_write on plates.containers;
drop policy if exists containers_update on plates.containers;
create policy containers_read on plates.containers for select using (plates.can_read(owner_email));
create policy containers_write on plates.containers for insert with check (plates.can_read(owner_email));
create policy containers_update on plates.containers for update using (plates.can_read(owner_email)) with check (plates.can_read(owner_email));
revoke all on plates.containers from anon, authenticated;
grant select, insert, update on plates.containers to authenticated;
grant select, insert, update, delete on plates.containers to service_role;
create index if not exists containers_sync_idx on plates.containers (updated_at);

-- ---- cooking a batch as it actually went (added 2026-12-03) -----------------------
-- cook_runs is one cook of a recipe: how many times it was made, each line
-- ticked off as it went in, skipped, or how much was used instead, and anything
-- added that the recipe doesn't have. Kept as you go, so a cook can be left and
-- picked up, and another app (the recipes app's cooking page) can fill in the
-- same record. food_id is the batch it became, which finishes it.
-- ingredient_nutrition is an ingredient's USDA figures per 100 g, looked up the
-- first time a change needs them and kept, so each is looked up once.
-- See docs/js/cook.js. Same household read/write rules as the tables above.
create table if not exists plates.cook_runs (
  id          uuid primary key,
  owner_email text not null default auth.email(),
  recipe_id   bigint not null,
  times       numeric not null default 1 check (times > 0 and times <= 20),
  lines       jsonb not null default '[]'::jsonb,
  extras      jsonb not null default '[]'::jsonb,
  food_id     uuid,
  -- How the finished batch was weighed: {container_id, loads, full, portions,
  -- servings}. Kept so a past batch can be opened again and corrected.
  weigh       jsonb,
  started_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
-- Added 2026-12-07, for the Plan screen's past batches.
alter table plates.cook_runs add column if not exists weigh jsonb;
create table if not exists plates.ingredient_nutrition (
  id             uuid primary key,
  owner_email    text not null default auth.email(),
  ingredient_key text not null,
  fdc_id         text,
  usda_name      text not null,
  per100         jsonb not null,
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz
);
do $$
declare t text;
begin
  foreach t in array array['cook_runs', 'ingredient_nutrition'] loop
    execute format('alter table plates.%I enable row level security', t);
    execute format('drop policy if exists %1$s_read   on plates.%1$I', t);
    execute format('drop policy if exists %1$s_write  on plates.%1$I', t);
    execute format('drop policy if exists %1$s_update on plates.%1$I', t);
    execute format('create policy %1$s_read on plates.%1$I for select using (plates.can_read(owner_email))', t);
    execute format('create policy %1$s_write on plates.%1$I for insert with check (plates.can_read(owner_email))', t);
    execute format('create policy %1$s_update on plates.%1$I for update using (plates.can_read(owner_email)) with check (plates.can_read(owner_email))', t);
    execute format('revoke all on plates.%I from anon, authenticated', t);
    execute format('grant select, insert, update on plates.%I to authenticated', t);
    execute format('grant select, insert, update, delete on plates.%I to service_role', t);
    execute format('create index if not exists %1$s_sync_idx on plates.%1$I (updated_at)', t);
  end loop;
end $$;

-- Where an ingredient's figures came from (added 2026-12-04): lookup-usda falls
-- back to FatSecret when USDA has nothing, and FatSecret's terms want its credit
-- shown wherever its data is. Null is an older row, which was USDA's.
alter table plates.ingredient_nutrition add column if not exists source text check (source in ('usda', 'fatsecret'));

-- A product's brand apart from its name (added 2026-12-03). A share sends only
-- a title, so the app guesses Walmart's own brands off the front and asks; the
-- name keeps the food and size, which is what the list matches and reads.
alter table plates.walmart_products add column if not exists brand text not null default '';

-- ---- keep reminding until checked off (added 2026-11-12) --------------------------
-- A food or med reminder switched to persistent comes back every 15 minutes,
-- uncapped, until checked off for the day — Taken for a med, Done for food — in
-- the app or from the notification. Food reminders can now be checked off too.
alter table plates.reminders add column if not exists persistent boolean not null default false;
grant update (persistent) on plates.reminders to authenticated;

create or replace function plates.set_reminder_taken(p_reminder uuid, p_day date, p_taken boolean)
  returns timestamptz
  language plpgsql security definer set search_path = ''
as $$
declare
  stamp timestamptz := case when p_taken then now() end;
begin
  if not plates.is_member() or not exists (
    select 1 from plates.reminders
    where id = p_reminder and owner_email = auth.email() and kind in ('food', 'meds')
  ) then
    raise exception 'not your reminder';
  end if;
  insert into plates.reminder_sends (reminder_id, owner_email, local_date, taken_at)
    values (p_reminder, auth.email(), p_day, stamp)
    on conflict (reminder_id, local_date) do update set taken_at = stamp;
  return stamp;
end;
$$;

-- ---- photos of you both (added 2026-11-18) ----------------------------------------
-- A progress photo taken together shows in both people's timelines, whoever's
-- phone took it. Reading it already works for the other person through
-- can_read() on the row and the bucket; only the owner can edit or delete it.
alter table plates.progress_photos add column if not exists together boolean not null default false;

-- ---- private messages (added 2026-11-20) ------------------------------------------
-- A conversation between the two of us, behind the progress-photo PIN. Unlike
-- the other shared tables this does not read through can_read(): share_grants
-- is about seeing someone's logs, and a message is readable by exactly its
-- sender and its recipient, nobody else, whatever grants exist. Sending still
-- requires a grant from the recipient, so a test account that is a member but
-- not part of the household cannot be messaged.
--
-- Unsend tombstones the row and clears the text; photo_path stays so the
-- sender can still delete the object, but a tombstoned photo is unreadable.
-- Deletes are soft, so there is no delete policy on the table.

create table if not exists plates.messages (
  id              uuid primary key,
  owner_email     text not null,          -- the sender
  recipient_email text not null,
  body            text,
  photo_path      text,
  sent_at         timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  check (deleted_at is not null or body is not null or photo_path is not null)
);

create index if not exists messages_updated_at on plates.messages (updated_at);

alter table plates.messages enable row level security;

create policy messages_read on plates.messages
  for select using (plates.is_member() and (plates.is_owner(owner_email) or plates.is_owner(recipient_email)));
create policy messages_write on plates.messages
  for insert with check (
    plates.is_member() and plates.is_owner(owner_email)
    and not plates.is_owner(recipient_email) and plates.can_read(recipient_email)
  );
create policy messages_update on plates.messages
  for update using (plates.is_owner(owner_email))
  with check (plates.is_owner(owner_email) and plates.can_read(recipient_email));

-- Live delivery while the conversation is open. Realtime applies the read
-- policy above per subscriber, so this does not widen who sees a row.
alter publication supabase_realtime add table plates.messages;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('plates-messages', 'plates-messages', false, 5242880,
        array['image/jpeg','image/webp','image/png'])
on conflict (id) do nothing;

-- Short video clips from the chat camera (camera.VIDEO_MAX_S, about 5 MB each).
-- 25 MB leaves room; messages.VIDEO_MAX_BYTES says so before an upload is refused.
update storage.buckets
   set file_size_limit = 26214400,
       allowed_mime_types = array['image/jpeg','image/webp','image/png','video/mp4','video/webm']
 where id = 'plates-messages';

create policy plates_messages_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'plates-messages'
    and exists (
      select 1 from plates.messages m
      where m.photo_path = storage.objects.name
        and m.deleted_at is null
        and plates.is_member()
        and (plates.is_owner(m.owner_email) or plates.is_owner(m.recipient_email))
    )
  );
create policy plates_messages_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'plates-messages' and plates.is_member());
create policy plates_messages_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'plates-messages'
    and exists (
      select 1 from plates.messages m
      where m.photo_path = storage.objects.name
        and plates.is_owner(m.owner_email)
    )
  );

-- The push to the other phone. A trigger rather than the app calling a
-- function, because a message written offline reaches the server whenever the
-- outbox drains, possibly with the app already closed. After insert only: the
-- outbox retrying an upsert lands as an update and must not buzz twice. The
-- push carries no text and no photo; see notify-message.
create or replace function plates.notify_message() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  secret text;
begin
  select value into secret from plates.app_config where key = 'cron_secret';
  if secret is null or new.deleted_at is not null then return new; end if;

  perform net.http_post(
    url := 'https://hyxttezhchkihuubyprb.supabase.co/functions/v1/notify-message',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret),
    body := jsonb_build_object('id', new.id)
  );
  return new;
end;
$$;

revoke execute on function plates.notify_message() from public, anon, authenticated;

drop trigger if exists messages_notify on plates.messages;
create trigger messages_notify after insert on plates.messages
  for each row execute function plates.notify_message();

-- Plate maths per person per exercise, on the row that already holds your
-- note. Null in either is the default from workout.plateDefault (barbell 45,
-- Smith 20, plate machine 0); a value is your own.
alter table plates.exercise_notes
  add column if not exists loads_plates boolean,
  add column if not exists start_weight_lb numeric check (start_weight_lb >= 0 and start_weight_lb <= 500);

-- ---- message reactions --------------------------------------------------------
--
-- One row per reaction, owned by whoever reacted, so each of you only ever
-- writes your own rows and the usual one-owner sync applies. Changing your
-- reaction updates the row; taking it back tombstones it. There is no unique
-- (message, person) constraint on purpose: two phones reacting offline would
-- make the second push fail forever in the outbox. The app shows the newest
-- live row per person instead.
--
-- Readable only by the two people in the message. The exists() below runs
-- under messages_read, so it already holds to sender-or-recipient.
create table if not exists plates.message_reactions (
  id          uuid primary key,
  owner_email text not null,          -- who reacted
  message_id  uuid not null,
  emoji       text not null check (char_length(emoji) between 1 and 16),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create index if not exists message_reactions_updated_at on plates.message_reactions (updated_at);

alter table plates.message_reactions enable row level security;

create policy message_reactions_read on plates.message_reactions
  for select using (
    plates.is_member()
    and exists (select 1 from plates.messages m where m.id = message_id)
  );
create policy message_reactions_write on plates.message_reactions
  for insert with check (
    plates.is_member() and plates.is_owner(owner_email)
    and exists (select 1 from plates.messages m where m.id = message_id)
  );
create policy message_reactions_update on plates.message_reactions
  for update using (plates.is_owner(owner_email))
  with check (plates.is_owner(owner_email));

alter publication supabase_realtime add table plates.message_reactions;

-- ---- reminders, the second pass (added 2026-11-24) -----------------------------
-- One reminder at several times: each time is its own row, sharing a series_id,
-- so the per-minute sender needs no change and a med twice a day is two doses,
-- each with its own Taken. sort_order is the member's own order for the list.
-- Three more kinds: weigh_in (quiet once weighed), training (quiet once a session
-- has started) and custom (the member's own words). And a switch for message
-- alerts, beside the one the forgotten-workout alert already had.
alter table plates.reminders add column if not exists series_id uuid;
alter table plates.reminders add column if not exists sort_order integer;
grant update (series_id, sort_order) on plates.reminders to authenticated;

alter table plates.reminders drop constraint if exists reminders_kind_check;
alter table plates.reminders add constraint reminders_kind_check
  check (kind in ('food', 'meds', 'morning', 'evening', 'weigh_in', 'training', 'custom'));

drop policy if exists reminders_add on plates.reminders;
create policy reminders_add on plates.reminders for insert
  with check (plates.is_member() and owner_email = auth.email()
              and kind in ('food', 'meds', 'weigh_in', 'training', 'custom'));
drop policy if exists reminders_edit on plates.reminders;
create policy reminders_edit on plates.reminders for update
  using (plates.is_member() and owner_email = auth.email())
  with check (plates.is_member() and owner_email = auth.email()
              and (deleted_at is null or kind not in ('morning', 'evening')));

create or replace function plates.set_reminder_taken(p_reminder uuid, p_day date, p_taken boolean)
  returns timestamptz
  language plpgsql security definer set search_path = ''
as $$
declare
  stamp timestamptz := case when p_taken then now() end;
begin
  if not plates.is_member() or not exists (
    select 1 from plates.reminders
    where id = p_reminder and owner_email = auth.email() and kind not in ('morning', 'evening')
  ) then
    raise exception 'not your reminder';
  end if;
  insert into plates.reminder_sends (reminder_id, owner_email, local_date, taken_at)
    values (p_reminder, auth.email(), p_day, stamp)
    on conflict (reminder_id, local_date) do update set taken_at = stamp;
  return stamp;
end;
$$;

alter table plates.notification_prefs add column if not exists messages boolean not null default true;

-- ---- each other's day (added 2026-11-24) --------------------------------------
-- Carter and Aana see everything of each other's, meds included, so reminders
-- and what was taken read through can_read() like food and weight already do.
-- Writing stays the owner's alone: these are the read policies only. The test
-- account has no share grants, so it still sees nobody's.
drop policy if exists reminders_read on plates.reminders;
create policy reminders_read on plates.reminders for select
  using (plates.is_member() and plates.can_read(owner_email));
drop policy if exists reminder_sends_read on plates.reminder_sends;
create policy reminder_sends_read on plates.reminder_sends for select
  using (plates.is_member() and plates.can_read(owner_email));

-- Nudges and cheers between the two of you. Written only by the send-nudge
-- function (service role), which checks the sender can see the recipient and
-- spaces nudges an hour apart; each side reads the ones they sent or got.
create table if not exists plates.nudges (
  id          uuid primary key default gen_random_uuid(),
  from_email  text not null,
  to_email    text not null,
  kind        text not null check (kind in ('nudge', 'cheer')),
  body        text not null check (char_length(body) between 1 and 120),
  created_at  timestamptz not null default now()
);
create index if not exists nudges_pair_time on plates.nudges (from_email, to_email, created_at desc);
alter table plates.nudges enable row level security;
drop policy if exists nudges_read on plates.nudges;
create policy nudges_read on plates.nudges for select
  using (plates.is_member() and (from_email = auth.email() or to_email = auth.email()));
revoke all on plates.nudges from anon, authenticated;
grant select on plates.nudges to authenticated;

-- ---- end-to-end encryption for messages ----------------------------------------
--
-- See docs/js/e2ee.js. A sealed message keeps ciphertext in `body` (so the
-- body-or-photo check still holds) and the locked message key plus which two
-- public keys were used in `enc`. Rows with no `enc` are the older, plain ones.
alter table plates.messages add column if not exists enc jsonb;
-- messages is granted column by column; without this every sealed message is
-- refused at sync ("permission denied for column enc") and nothing sends.
grant select (enc), insert (enc), update (enc) on plates.messages to authenticated;

-- Each person's current public key. Every member can read them: a public key
-- is meant to be public, and the other person needs it to lock for you.
create table if not exists plates.chat_keys (
  owner_email text primary key,
  key_id      text not null,
  public_key  text not null,
  updated_at  timestamptz not null default now()
);
alter table plates.chat_keys enable row level security;
create policy chat_keys_read on plates.chat_keys
  for select using (plates.is_member());
create policy chat_keys_write on plates.chat_keys
  for insert with check (plates.is_member() and plates.is_owner(owner_email));
create policy chat_keys_update on plates.chat_keys
  for update using (plates.is_owner(owner_email))
  with check (plates.is_owner(owner_email));
revoke all on plates.chat_keys from anon;
grant select, insert, update on plates.chat_keys to authenticated;

-- Each person's private key, locked with the chat key only their password
-- manager holds. Useless to the server, and readable by its owner alone anyway.
create table if not exists plates.chat_key_vault (
  owner_email     text primary key,
  key_id          text not null,
  wrapped_private text not null,
  wrap_iv         text not null,
  updated_at      timestamptz not null default now()
);
alter table plates.chat_key_vault enable row level security;
create policy chat_key_vault_read on plates.chat_key_vault
  for select using (plates.is_member() and plates.is_owner(owner_email));
create policy chat_key_vault_write on plates.chat_key_vault
  for insert with check (plates.is_member() and plates.is_owner(owner_email));
create policy chat_key_vault_update on plates.chat_key_vault
  for update using (plates.is_owner(owner_email))
  with check (plates.is_owner(owner_email));
revoke all on plates.chat_key_vault from anon;
grant select, insert, update on plates.chat_key_vault to authenticated;

-- Sealed photos and clips are uploaded as opaque .bin objects.
update storage.buckets
   set allowed_mime_types = array['image/jpeg','image/webp','image/png','video/mp4','video/webm','application/octet-stream']
 where id = 'plates-messages';

-- ---- supersets and your own exercises (added 2026-12-02) ---------------------------
-- A superset is exercises done back to back, resting after the round. Every
-- set of each exercise in one carries the same superset_id, as does each of a
-- routine's exercises in one; exercises are in it while they sit next to each
-- other with that id (see workout.markSupersets). Hevy's own superset numbers
-- become ids on import. Covered by the tables' existing policies and grants.
alter table plates.session_sets      add column if not exists superset_id text;
alter table plates.routine_exercises add column if not exists superset_id text;

-- ---- a recipe's nutrition from its ingredients (added 2026-12-03) ----------------
-- Plates adds each recipe up from its ingredient lines (USDA per 100 g, see
-- docs/js/recipe-nutrition.js) and writes the per-serving figures onto the
-- recipe itself, so the recipes app shows the numbers Plates logs. Members only,
-- whoever wrote the recipe: the recipes app's own update policy is owner-only,
-- and this writes nothing but the six figures, the rest of the label
-- (label_nutrients, keys as measures.js LABEL_FIGURES), the grams per serving
-- and where they came from. Numbers typed in by hand stay unless someone chose
-- to replace them. The label and grams ride in p_figures as `label` and
-- `serving_grams` (changed 2026-12-28), so the signature, and an app version
-- still cached without them, stay as they were; missing, they are cleared
-- rather than left beside six figures they no longer match.
-- Needs 'ingredients' in public.recipes' nutrition_source check, which the
-- recipes app's schema.sql carries.
create or replace function plates.set_recipe_nutrition(p_recipe bigint, p_figures jsonb, p_replace_manual boolean default false)
  returns void
  language plpgsql security definer set search_path = ''
as $$
declare
  f text;
begin
  if not plates.is_member() then
    raise exception 'Only Plates members can set a recipe''s nutrition' using errcode = '42501';
  end if;
  foreach f in array array['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg'] loop
    if jsonb_typeof(p_figures -> f) not in ('number', 'null') or (p_figures ->> f)::numeric < 0 then
      raise exception 'Bad figure for %', f using errcode = '22023';
    end if;
  end loop;
  if p_figures ->> 'calories' is null then
    raise exception 'A recipe''s nutrition needs its calories' using errcode = '22023';
  end if;
  if jsonb_typeof(p_figures -> 'serving_grams') not in ('number', 'null') or (p_figures ->> 'serving_grams')::numeric < 0 then
    raise exception 'Bad figure for serving_grams' using errcode = '22023';
  end if;
  if jsonb_typeof(p_figures -> 'label') not in ('object', 'null') then
    raise exception 'Bad label' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_each(case when jsonb_typeof(p_figures -> 'label') = 'object' then p_figures -> 'label' else '{}' end) e
             where jsonb_typeof(e.value) not in ('number', 'null') or (jsonb_typeof(e.value) = 'number' and e.value::numeric < 0)) then
    raise exception 'Bad figure in the label' using errcode = '22023';
  end if;
  update public.recipes set
    calories   = (p_figures ->> 'calories')::numeric,
    protein_g  = (p_figures ->> 'protein_g')::numeric,
    carbs_g    = (p_figures ->> 'carbs_g')::numeric,
    fat_g      = (p_figures ->> 'fat_g')::numeric,
    fiber_g    = (p_figures ->> 'fiber_g')::numeric,
    sodium_mg  = (p_figures ->> 'sodium_mg')::numeric,
    label_nutrients = case when jsonb_typeof(p_figures -> 'label') = 'object' then p_figures -> 'label' end,
    serving_grams = (p_figures ->> 'serving_grams')::numeric,
    nutrition_source = 'ingredients',
    nutrition_updated_at = now()
  where id = p_recipe
    and (p_replace_manual or nutrition_source is distinct from 'manual');
end;
$$;
revoke all on function plates.set_recipe_nutrition(bigint, jsonb, boolean) from public, anon;
grant execute on function plates.set_recipe_nutrition(bigint, jsonb, boolean) to authenticated;

-- ---- shared ingredient lookups (added 2026-12-04) ---------------------------------
-- What lookup-usda's ingredient mode answered for a search, kept so each one is
-- asked of USDA (or FatSecret) once, for both this app and the recipes app. The
-- whole ranked list is kept, as the match picker lists every result. `ranking`
-- is the version of the ranking that made it: a row made by an older one is
-- asked again. Only lookup-usda reads or writes it, with the service role; the
-- apps get no access at all. A person's own pick stays in ingredient_nutrition.
create table if not exists plates.ingredient_lookups (
  query        text primary key,
  ranking      text not null,
  source       text not null check (source in ('usda', 'fatsecret')),
  results      jsonb not null,
  looked_up_at timestamptz not null default now()
);
alter table plates.ingredient_lookups enable row level security;
revoke all on plates.ingredient_lookups from anon, authenticated;
grant select, insert, update, delete on plates.ingredient_lookups to service_role;

-- ---- shared ingredient reference (added 2026-12-04) --------------------------------
-- Picked matches, learned weights and Walmart products are the household's
-- reference data, not anyone's own: every member reads every row, so each adds
-- a recipe up from the same rows, and where two kept one for the same thing the
-- newest wins (measures.js). Writing stays as it was. Recipes editors read them
-- through lookup-usda's reference mode, never here: these policies don't
-- consult the recipes allowlist.
do $$
declare t text;
begin
  foreach t in array array['ingredient_nutrition', 'ingredient_measures', 'walmart_products'] loop
    execute format('drop policy if exists %1$s_read on plates.%1$I', t);
    execute format('create policy %1$s_read on plates.%1$I for select using (plates.is_member())', t);
  end loop;
end $$;

-- ---- container weights (added 2026-12-04) ----------------------------------------
-- "1 jar marinara" can't be added up without what a jar of it weighs, so the
-- containers are learnable units too (measures.js LEARNABLE, plan-week MEASURE_UNITS).
alter table plates.ingredient_measures drop constraint if exists ingredient_measures_unit_check;
alter table plates.ingredient_measures add constraint ingredient_measures_unit_check
  check (unit in ('cup', 'each', 'clove', 'slice', 'bunch', 'can', 'package', 'jar', 'bottle', 'box', 'bag'));

-- A logged meal's foods (added 2026-12-06). A saved meal logs as one entry with
-- the meal's totals; `items` keeps each food at its share, snapshotted like any
-- entry, so the entry can show them and change them for that log only.
alter table plates.food_log add column if not exists items jsonb;

-- A food made from a recipe (added 2026-12-07). recipeToDraft has always said
-- source 'recipe', which the check above didn't allow, so the first recipe
-- logged was refused on upload and held up every write queued behind it.
alter table plates.foods drop constraint if exists foods_source_check;
alter table plates.foods add constraint foods_source_check
  check (source in ('off','usda','fatsecret','manual','label_photo','recipe'));

-- ---- a photo of each pot (added 2026-12-07) ---------------------------------------
-- So the two of you can tell the pots apart in the list. Private: an object is
-- readable only while a pot you can read points at it, like progress photos.
-- Any member may upload or remove one, as either of you may change a pot.
alter table plates.containers add column if not exists photo_path text;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('plates-pots', 'plates-pots', false, 2097152, array['image/jpeg'])
on conflict (id) do nothing;
drop policy if exists plates_pots_read on storage.objects;
drop policy if exists plates_pots_insert on storage.objects;
drop policy if exists plates_pots_delete on storage.objects;
create policy plates_pots_read on storage.objects for select to authenticated
  using (bucket_id = 'plates-pots' and exists (
    select 1 from plates.containers c where c.photo_path = storage.objects.name and plates.can_read(c.owner_email)));
create policy plates_pots_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'plates-pots' and plates.is_member());
create policy plates_pots_delete on storage.objects for delete to authenticated
  using (bucket_id = 'plates-pots' and plates.is_member());

-- ---- the product a batch's ingredient was (added 2026-12-07) -----------------------
-- Which of your foods an ingredient was when you cooked (Great Value nonfat
-- Greek yogurt, not USDA's generic one), remembered for the household so the
-- next batch takes it again. See cook.js. Apart from ingredient_nutrition on
-- purpose: that is shared with the recipes app, whose figures keep the generic
-- matches. per100 is the food's figures when it was picked, a snapshot.
create table if not exists plates.ingredient_products (
  id             uuid primary key,
  owner_email    text not null default auth.email(),
  ingredient_key text not null,
  food_id        uuid,
  name           text not null,
  per100         jsonb not null,
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz
);
do $$
declare t text;
begin
  foreach t in array array['ingredient_products'] loop
    execute format('alter table plates.%I enable row level security', t);
    execute format('drop policy if exists %1$s_read   on plates.%1$I', t);
    execute format('drop policy if exists %1$s_write  on plates.%1$I', t);
    execute format('drop policy if exists %1$s_update on plates.%1$I', t);
    execute format('create policy %1$s_read on plates.%1$I for select using (plates.can_read(owner_email))', t);
    execute format('create policy %1$s_write on plates.%1$I for insert with check (plates.can_read(owner_email))', t);
    execute format('create policy %1$s_update on plates.%1$I for update using (plates.can_read(owner_email)) with check (plates.can_read(owner_email))', t);
    execute format('revoke all on plates.%I from anon, authenticated', t);
    execute format('grant select, insert, update on plates.%I to authenticated', t);
    execute format('grant select, insert, update, delete on plates.%I to service_role', t);
    execute format('create index if not exists %1$s_sync_idx on plates.%1$I (updated_at)', t);
  end loop;
end $$;
-- Whether per100 is per 100 g or per 100 ml: milk is measured by volume, and
-- goes into a batch by what a cup of the ingredient weighs.
alter table plates.ingredient_products add column if not exists basis text not null default 'g'
  check (basis in ('g', 'ml'));

-- Every Taken code sent for a dose that day (added 2026-12-07). Each ask had a
-- new code and only the latest was kept, so Taken on a phone still showing an
-- earlier ask marked nothing, and looked as if it had.
alter table plates.reminder_sends add column if not exists token_hashes text[] not null default '{}';

-- An older change never replaces a newer one (added 2026-12-07). The app syncs
-- by upsert, last write wins on updated_at, but the server took any upsert: a
-- phone that edited a row offline and came back after the laptop had edited
-- it since put its older copy over the newer one. Skipping the update, rather
-- than raising, lets the push carry on; the pull then brings the newer row
-- down to the phone. Every table sync.js pulls; keep the two lists the same.
create or replace function plates.keep_newer() returns trigger
  language plpgsql set search_path = ''
as $$
begin
  if new.updated_at < old.updated_at then return null; end if;
  return new;
end;
$$;

revoke execute on function plates.keep_newer() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'goals', 'day_templates', 'foods', 'food_log', 'weight_log', 'meal_combos',
    'exercises', 'routines', 'routine_exercises', 'sessions', 'session_sets',
    'exercise_notes', 'progress_photos', 'day_marks', 'meal_plans',
    'shopping_items', 'walmart_items', 'walmart_products', 'ingredient_measures',
    'containers', 'cook_runs', 'ingredient_nutrition', 'ingredient_products',
    'messages', 'message_reactions'
  ] loop
    execute format('drop trigger if exists %1$s_keep_newer on plates.%1$I', t);
    execute format('create trigger %1$s_keep_newer before update on plates.%1$I for each row execute function plates.keep_newer()', t);
  end loop;
end $$;

-- One guess at a pairing code at a time (added 2026-12-07). watch-pair read the
-- live codes, then wrote each one's count back as what it read plus one, so a
-- burst of guesses sent together all read the same count and counted as one:
-- far more than MAX_FAILURES guesses could be had before the codes burned.
-- Checked and counted here under one lock instead, so each guess is counted
-- before the next is judged. Returns the code's owner on a match, else null.
create or replace function plates.redeem_watch_code(p_hash text, p_max integer)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  owner text;
begin
  perform pg_advisory_xact_lock(hashtext('plates.watch_pairings'));

  update plates.watch_pairings set used_at = now()
   where id = (
     select id from plates.watch_pairings
      where code_hash = p_hash and used_at is null and expires_at > now() and failed_attempts < p_max
      limit 1
   )
   returning owner_email into owner;

  if owner is null then
    update plates.watch_pairings set failed_attempts = failed_attempts + 1
     where used_at is null and expires_at > now();
  end if;
  return owner;
end;
$$;

revoke execute on function plates.redeem_watch_code(text, integer) from public, anon, authenticated;
grant execute on function plates.redeem_watch_code(text, integer) to service_role;

-- "Typing…" on a private channel (added 2026-12-07). It was a public Realtime
-- broadcast, which anyone holding the anon key (it ships in the page) could
-- join: watch when either of you was typing, or send typing of their own.
-- Private channels are checked against realtime.messages; these let members
-- in to this one topic only, so nothing else on the project changes.
drop policy if exists plates_typing_read on realtime.messages;
drop policy if exists plates_typing_send on realtime.messages;
create policy plates_typing_read on realtime.messages for select to authenticated
  using (realtime.topic() = 'plates-typing' and extension = 'broadcast' and plates.is_member());
create policy plates_typing_send on realtime.messages for insert to authenticated
  with check (realtime.topic() = 'plates-typing' and extension = 'broadcast' and plates.is_member());

-- When the server took each row (added 2026-12-07), which is what sync pulls
-- by. It pulled by updated_at, which the phone stamps from its own clock: a
-- phone running fast put the stamps ahead, every other device's cursor jumped
-- ahead with them, and changes made after that with the right time sat behind
-- the cursor and never came down. updated_at still decides which of two edits
-- wins (keep_newer); synced_at only says what's new to fetch. Backfilled from
-- updated_at so the cursors devices already hold carry straight over, and set
-- by trigger after keep_newer (triggers run in name order), so a skipped stale
-- write doesn't count as news.
create or replace function plates.stamp_synced() returns trigger
  language plpgsql set search_path = ''
as $$
begin
  new.synced_at := clock_timestamp();
  return new;
end;
$$;

revoke execute on function plates.stamp_synced() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'goals', 'day_templates', 'foods', 'food_log', 'weight_log', 'meal_combos',
    'exercises', 'routines', 'routine_exercises', 'sessions', 'session_sets',
    'exercise_notes', 'progress_photos', 'day_marks', 'meal_plans',
    'shopping_items', 'walmart_items', 'walmart_products', 'ingredient_measures',
    'containers', 'cook_runs', 'ingredient_nutrition', 'ingredient_products',
    'messages', 'message_reactions'
  ] loop
    if not exists (select 1 from information_schema.columns
                    where table_schema = 'plates' and table_name = t and column_name = 'synced_at') then
      execute format('alter table plates.%I add column synced_at timestamptz', t);
      execute format('update plates.%I set synced_at = updated_at', t);
      execute format('alter table plates.%I alter column synced_at set default now(), alter column synced_at set not null', t);
    end if;
    execute format('create index if not exists %1$s_synced_idx on plates.%1$I (synced_at, id)', t);
    execute format('drop trigger if exists %1$s_synced_at on plates.%1$I', t);
    execute format('create trigger %1$s_synced_at before insert or update on plates.%1$I for each row execute function plates.stamp_synced()', t);
  end loop;
end $$;

-- ---- meals waiting to be gone through (added 2026-12-07) --------------------------
-- Meals brought in from Samsung Health wait on the Plan tab until each of their
-- foods is swapped for a Plates food and the meal is kept, or it is removed.
-- Blank, not false, for every other meal: a bulk upsert fills a key one row
-- leaves out with null, and null has to mean "an ordinary meal".
alter table plates.meal_combos add column if not exists pending_review boolean;

-- ---- shared meals and batch foods (added 2026-12-07) ----------------------------
-- The Samsung meals are one list for the household: whoever keeps one keeps it
-- for both, and either can edit or remove it. Only rows marked shared open up;
-- every other meal stays its owner's alone. Blank, not false, for the same
-- bulk-upsert reason as pending_review.
alter table plates.meal_combos add column if not exists shared boolean;
alter policy meal_combos_update on plates.meal_combos
  using (plates.is_owner(owner_email) or (shared is true and plates.can_read(owner_email)))
  with check (plates.is_owner(owner_email) or (shared is true and plates.can_read(owner_email)));
alter policy meal_combos_write on plates.meal_combos
  with check (plates.is_member() and (plates.is_owner(owner_email) or (shared is true and plates.can_read(owner_email))));

-- The Plan tab is shared, and a batch's food is part of it: correcting the
-- servings of a batch the other person started has to be allowed to land.
-- Only foods a cook run points at; ordinary foods stay their owner's.
alter policy foods_update on plates.foods
  using (plates.is_member() and ((owner_email is null) or plates.is_owner(owner_email)
    or (plates.can_read(owner_email) and exists (select 1 from plates.cook_runs r where r.food_id = foods.id))))
  with check (plates.is_member() and ((owner_email is null) or plates.is_owner(owner_email)
    or (plates.can_read(owner_email) and exists (select 1 from plates.cook_runs r where r.food_id = foods.id))));
alter policy foods_write on plates.foods
  with check (plates.is_member() and ((owner_email is null) or plates.is_owner(owner_email)
    or (plates.can_read(owner_email) and exists (select 1 from plates.cook_runs r where r.food_id = foods.id))));

-- ---- photos of you both are both people's (added 2026-12-18) ---------------------
-- A photo of the two of you can be edited or deleted by either, as the viewer
-- offers; it stays its first owner's. Deletes are soft, so that is an update.
-- The insert policy opens the same way because sync's upsert is checked
-- against it too. The bucket lets either remove a deleted one's file.
alter policy progress_photos_update on plates.progress_photos
  using (plates.is_owner(owner_email) or (together and plates.can_read(owner_email)))
  with check (plates.is_owner(owner_email) or (together and plates.can_read(owner_email)));
alter policy progress_photos_write on plates.progress_photos
  with check (plates.is_member() and (plates.is_owner(owner_email) or (together and plates.can_read(owner_email))));
alter policy plates_progress_delete on storage.objects
  using (
    bucket_id = 'plates-progress'
    and exists (
      select 1 from plates.progress_photos pp
      where pp.object_path = storage.objects.name
        and (plates.is_owner(pp.owner_email) or (pp.together and plates.can_read(pp.owner_email)))
    )
  );

-- ---- how many of something make one serving (added 2026-12-21) ----------------
-- "One serving is 4 pieces": a count and its word, typed in by hand when the
-- source never said, so a food logged in servings can be logged by the piece,
-- slice, cracker or whatever the word is. Stored entries stay in servings.
alter table plates.foods
  add column if not exists serving_count numeric check (serving_count is null or serving_count > 0),
  add column if not exists serving_count_unit text check (serving_count_unit is null or length(serving_count_unit) <= 30);

-- ---- either of you can act as the other (added 2026-12-22) ---------------------
-- Switching to the person you share with makes every screen theirs: you log,
-- train, weigh in, set goals and reminders as them. So everything of theirs you
-- can read, you can also change. Grants are mutual, so it works both ways; the
-- test account has none and can change nothing of anyone's. Messages, chat keys,
-- push subscriptions, membership and the grants themselves stay each person's
-- own: an encrypted chat can't be read as someone else, and the rest is identity.
create or replace function plates.can_write(row_owner text) returns boolean
  language sql security definer stable set search_path = ''
as $$
  select plates.can_read(row_owner);
$$;

do $$
declare
  p record;
  q text;
  c text;
  stmt text;
begin
  for p in
    select tablename, policyname, cmd, qual, with_check from pg_policies
    where schemaname = 'plates' and cmd <> 'SELECT'
      and tablename in ('day_marks', 'day_templates', 'exercise_notes', 'exercises', 'food_log', 'foods',
        'goals', 'meal_combos', 'progress_photos', 'routine_exercises', 'routines', 'session_sets',
        'sessions', 'weight_log', 'notification_prefs', 'reminders')
  loop
    q := replace(replace(p.qual, 'plates.is_owner(owner_email)', 'plates.can_write(owner_email)'),
                 '(owner_email = auth.email())', 'plates.can_write(owner_email)');
    c := replace(replace(p.with_check, 'plates.is_owner(owner_email)', 'plates.can_write(owner_email)'),
                 '(owner_email = auth.email())', 'plates.can_write(owner_email)');
    stmt := format('alter policy %I on plates.%I', p.policyname, p.tablename);
    if q is not null then stmt := stmt || format(' using (%s)', q); end if;
    if c is not null then stmt := stmt || format(' with check (%s)', c); end if;
    execute stmt;
  end loop;
end $$;

alter policy plates_progress_delete on storage.objects
  using (
    bucket_id = 'plates-progress'
    and exists (
      select 1 from plates.progress_photos pp
      where pp.object_path = storage.objects.name
        and (plates.can_write(pp.owner_email) or (pp.together and plates.can_read(pp.owner_email)))
    )
  );

-- A dose can be ticked as the other person too; the send is filed under the
-- reminder's owner, not whoever tapped it.
create or replace function plates.set_reminder_taken(p_reminder uuid, p_day date, p_taken boolean)
  returns timestamptz
  language plpgsql security definer set search_path = ''
as $$
declare
  stamp timestamptz := case when p_taken then now() end;
  who text;
begin
  select owner_email into who from plates.reminders
    where id = p_reminder and kind not in ('morning', 'evening');
  if who is null or not plates.can_write(who) then
    raise exception 'not your reminder';
  end if;
  insert into plates.reminder_sends (reminder_id, owner_email, local_date, taken_at)
    values (p_reminder, who, p_day, stamp)
    on conflict (reminder_id, local_date) do update set taken_at = stamp;
  return stamp;
end;
$$;
