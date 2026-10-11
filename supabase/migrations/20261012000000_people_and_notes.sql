-- NeuroNarrator: people and notes in Postgres, one private library per signed-in user.
--
-- How to use: paste this whole file into the Supabase dashboard SQL editor and press Run.
-- It is safe to run more than once: tables and indexes are only created when missing, and the
-- constraints and policies are dropped and created again with the same definition.
-- It does not touch any other table and it deletes no data.

-- ---------------------------------------------------------------------------------------------
-- 1. people: one row per person the user knows.
--    user_id   who owns the row. Filled in by the database from the login (auth.uid()), so the
--              app never has to send it and cannot send somebody else's.
--    descriptor the face, as the 128 numbers face-api.js produces. Never a photo. It is empty
--              (null) for a person who has no face saved.
--    Deleting a user account deletes that user's people (on delete cascade).
-- ---------------------------------------------------------------------------------------------
create table if not exists public.people (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null,
  relation    text not null default '',
  descriptor  double precision[],
  last_seen   timestamptz,
  created_at  timestamptz not null default now(),
  is_sample   boolean not null default false
);

-- A saved face must be exactly 128 numbers in a plain one-dimensional list, or absent.
-- cardinality() counts the elements, and array_ndims() refuses a nested list such as 2 x 64.
alter table public.people drop constraint if exists people_descriptor_128;
alter table public.people add constraint people_descriptor_128
  check (descriptor is null or (array_ndims(descriptor) = 1 and cardinality(descriptor) = 128));

-- ---------------------------------------------------------------------------------------------
-- 2. notes: one row per note about a person.
--    person_id links the note to its person. Deleting a person deletes their notes
--              (on delete cascade), so a note can never be left without a person.
--    source    how the note was made. These are the four values the app uses
--              (src/lib/memory.ts): 'note' = typed by the user, 'dictation' = spoken and then
--              reviewed, 'sample' = part of the fictional sample story, 'sighting' = written
--              automatically when a saved face is recognised.
-- ---------------------------------------------------------------------------------------------
create table if not exists public.notes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  person_id    uuid not null references public.people (id) on delete cascade,
  title        text not null default '',
  body         text not null default '',
  occurred_at  timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  source       text not null default 'note'
);

-- Only the four known kinds of note are accepted.
alter table public.notes drop constraint if exists notes_source_known;
alter table public.notes add constraint notes_source_known
  check (source in ('note', 'dictation', 'sample', 'sighting'));

-- ---------------------------------------------------------------------------------------------
-- 3. Indexes: make the app's usual lookups fast.
--    people(user_id)                 "all of my people"
--    notes(person_id, occurred_at)   "this person's notes, newest first"
--    notes(user_id)                  "all of my notes"
-- ---------------------------------------------------------------------------------------------
create index if not exists people_user_id_idx on public.people (user_id);
create index if not exists notes_person_occurred_idx on public.notes (person_id, occurred_at desc);
create index if not exists notes_user_id_idx on public.notes (user_id);

-- ---------------------------------------------------------------------------------------------
-- 4. Row level security: the database itself checks every row against the login.
--    With it switched on and no matching policy, a request sees nothing and can change nothing.
--    The policies below allow a signed-in user ("authenticated") to read, add, change and
--    delete only rows whose user_id is their own id. Someone who is not signed in ("anon")
--    gets no policy, so the public key alone reads nothing.
-- ---------------------------------------------------------------------------------------------
alter table public.people enable row level security;
alter table public.notes enable row level security;

-- people: read, add, change, delete your own rows only.
drop policy if exists "people_select_own" on public.people;
create policy "people_select_own" on public.people
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "people_insert_own" on public.people;
create policy "people_insert_own" on public.people
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "people_update_own" on public.people;
create policy "people_update_own" on public.people
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "people_delete_own" on public.people;
create policy "people_delete_own" on public.people
  for delete to authenticated
  using (user_id = auth.uid());

-- notes: the same four rules, plus one more check when a note is added or changed. The foreign
-- key only proves that the person exists; it does not look at who owns that person. So the
-- policy also requires the person to be one of the signed-in user's own people. Without it a
-- user who somehow learned another user's person id could attach a note to it.
drop policy if exists "notes_select_own" on public.notes;
create policy "notes_select_own" on public.notes
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "notes_insert_own" on public.notes;
create policy "notes_insert_own" on public.notes
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.people p where p.id = person_id and p.user_id = auth.uid())
  );

drop policy if exists "notes_update_own" on public.notes;
create policy "notes_update_own" on public.notes
  for update to authenticated
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.people p where p.id = person_id and p.user_id = auth.uid())
  );

drop policy if exists "notes_delete_own" on public.notes;
create policy "notes_delete_own" on public.notes
  for delete to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------------------------
-- 5. Table privileges for the API roles. New Supabase projects grant these automatically, but
--    stating them makes the file work on a project where the defaults were changed. Row level
--    security above still decides which rows; "anon" is given nothing.
-- ---------------------------------------------------------------------------------------------
grant select, insert, update, delete on public.people to authenticated;
grant select, insert, update, delete on public.notes to authenticated;
revoke all on public.people from anon;
revoke all on public.notes from anon;
