# Postgres + login version: setup by hand

This copy of NeuroNarrator (`nn-postgres`, branch `feat/postgres`) keeps people and notes in a Postgres database hosted by Supabase, and asks you to sign in. The demo copy (`nn-demo`, port 8082) is untouched and still uses the browser's own storage.

Nothing in the live Supabase project has been changed yet. The app will show "The database tables are missing" until you do step 1.

## Words used here

- **Postgres**: a database server. Data lives in tables made of rows and columns, and you ask for it with SQL.
- **Supabase**: a hosted service that gives you a Postgres database, a login system (Supabase Auth) and an HTTP API in front of the database, so a browser app can use them without a server of your own.
- **Migration**: a SQL file that creates or changes tables. Here it is `supabase/migrations/20261012000000_people_and_notes.sql`.
- **Row level security (RLS)**: a Postgres feature. For every row a request touches, the database checks a rule (a "policy"). Here the rule is "the row's `user_id` equals the id of whoever is signed in".
- **Session**: proof that you signed in. Supabase gives the browser a signed token, and the browser sends it with every request.

## Which Supabase project?

Use the project that `.env` points to (`VITE_SUPABASE_URL`). In this checkout that is **not** the project named in `supabase/config.toml`. The project ref is the 20-letter part of the URL: `https://<ref>.supabase.co`. Open that project in the dashboard before you run anything.

## 1. Create the tables

1. Open https://supabase.com/dashboard and choose the project from `.env`.
2. In the left menu open **SQL Editor**, then **New query**.
3. Open `supabase/migrations/20261012000000_people_and_notes.sql` in your editor, copy all of it, and paste it into the query box.
4. Press **Run**. You should see "Success. No rows returned".

The file is safe to run again: it only creates what is missing and re-creates the rules with the same definition. It creates two tables (`public.people`, `public.notes`), three indexes, and turns on row level security with four policies per table. It deletes no data.

## 2. Turn off "Confirm email" for the demo

By default Supabase emails a confirmation link to every new account and refuses sign-in until the link is opened. The built-in email sender is also rate-limited. For a demo, switch it off:

1. Dashboard, left menu: **Authentication**.
2. Open **Sign In / Providers** (older dashboards: **Providers**), then **Email**.
3. Turn **Confirm email** off and press **Save**.

If you leave it on, the app still works: after "Create an account" it tells you to open the confirmation email and then sign in.

## 3. Start this copy

```bash
cd /Users/gannojisathvik/nn-postgres
npm run dev -- --port 8083 --strictPort
```

Open http://localhost:8083. `--strictPort` makes Vite stop with an error if 8083 is taken, so it can never land on the demo's port 8082. Do not run `npm install` here: `node_modules` is a link shared with the demo copy.

## 4. Try it

1. You land on the sign-in page. Choose **Create an account**, enter an email and a password of 6 or more characters, and submit. With "Confirm email" off you go straight to the Memory space.
2. **Add person**: type a name, choose **Turn on camera**, **Take photo**, then **Add person with face**.
3. Select the person, add a note, and save it.
4. Open **/vision**, start the camera, and let it see the same face. It should say the name. A note with source `sighting` is written automatically, at most once every 10 minutes per person.
5. Open **/database**. It reads the two tables straight from Postgres and shows the real column names. The face column shows "128 numbers" and the first four only.
6. **Sign out** (top of the Memory space or of /database). You return to the sign-in page, and `/`, `/vision` and `/database` all redirect there until you sign in again.

To see row level security working: create a second account with another email. It starts with an empty library and cannot see the first account's people.

## 5. Check the rows in the dashboard

1. Dashboard, left menu: **Table Editor**, schema `public`.
2. Open **people**. You should see one row per person: `name`, `relation`, `descriptor` (a list of 128 numbers, or NULL when no face was saved), `last_seen`, `created_at`, `is_sample`, and `user_id`.
3. Open **notes**. Each row has `person_id` (the `id` of a row in `people`), `title`, `body`, `occurred_at`, `source` and `user_id`.
4. Dashboard, **Authentication**, **Users** lists the accounts. A user's id there is the `user_id` in both tables.
5. Each table shows an "RLS enabled" badge. **Authentication**, **Policies** lists the four policies per table.

The Table Editor shows every user's rows because the dashboard connects as the database owner, which row level security does not restrict. The app connects as the signed-in user and gets only that user's rows.

To prove a delete cascades: delete a person in the app, then refresh **notes** in the Table Editor. That person's notes are gone too.

## If something goes wrong

| What you see | Cause | Fix |
|---|---|---|
| "The database tables are missing" | Step 1 not done, or done in a different project than `.env` points to | Run the SQL file in the project from `.env` |
| "Account created, but you are not signed in yet" | "Confirm email" is on | Step 2, or open the email link and sign in |
| "This email has not been confirmed yet" | The account was created while "Confirm email" was on | Dashboard, Authentication, Users: confirm or delete the user and sign up again |
| "Too many attempts" on sign-up | Supabase's built-in email sender is rate-limited | Step 2, then wait a minute |
| "The database refused this change" | The session expired, or the policies are missing | Sign out and in again; re-run the SQL file |
| Port 8083 is in use | Another dev server holds it | Stop that one; do not drop `--strictPort` |

To go back to the old version, use the demo copy. To remove the tables: `drop table public.notes; drop table public.people;` in the SQL editor (this deletes the data in them).

## What to say

**Why Postgres instead of IndexedDB.** IndexedDB is a database inside one browser on one device. Clear the browser data or pick up another phone and the people and notes are gone. A blind user who relies on the app to recognise their family cannot afford that. Postgres is a server database, so the same library follows the person to any device they sign in on. It also lets the database enforce the rules instead of trusting the app's code: a face must be exactly 128 numbers, a note must belong to a person that exists, and deleting a person deletes their notes in the same step.

**Why Supabase.** The app already used Supabase for its three edge functions, so no new vendor was added. Supabase gives a real Postgres database, a login system, and an HTTP API over the tables, all usable from the browser with the client library that was already installed. I did not have to build and host a backend server to get login and per-user data.

**What row level security is.** Normally an app server decides who may see which rows. Here the browser talks to the database's API directly, so the database has to decide. Every row has a `user_id` column. Each table has policies that say: you may read, add, change or delete a row only if its `user_id` is your own id, taken from your sign-in token. The key in the browser is public, so without these policies anyone could read everything. With them, a request that is not signed in gets nothing, and a signed-in user gets only their own rows, even if the app's code had a bug. The check runs inside Postgres on every request.

**How face matching stays fast.** The app reads the signed-in user's people once after sign-in and keeps them in memory. Matching a face compares 128 numbers against that copy in the browser, so no database call happens per camera frame. Every add, edit or delete goes to Postgres first and then updates the copy. If the database is slow or unreachable, the camera and the spoken description keep working and a status message is shown.

**The honest limits.**

- A face descriptor is biometric data. Before, it never left the device. Now it is stored on a server as 128 numbers per person. It is not a photo and a face cannot be redrawn from it in any ordinary way, but it can still be used to recognise that person, so it must be treated as sensitive. It is protected by login and row level security, and by Supabase's disk encryption, but it is not encrypted with a key only the user holds. Anyone with admin access to the Supabase project can read it.
- The people being recognised have not signed up for anything. Storing their face data on a server would need their consent in a real product.
- It needs a network connection to sign in and to save. There is no offline mode and no queue for changes made offline; a save that fails is reported, not retried later.
- Matching is still a straight comparison against every saved person in the browser. That is fine for tens or hundreds of people, not for thousands. Doing the search in the database would need the `pgvector` extension.
- The database client has no multi-step transactions from the browser. The sample story and its removal are a few separate requests written to be safe to repeat, not one atomic step.
- Two tabs or two devices do not sync live. A tab reads the database again when another tab of the same browser saves something or when you come back to it, not the moment another device changes something.
- Email + password only: no password reset screen, no social login, no two-factor.
- Existing data in the browser version is not copied over. The Postgres version starts empty.
- The automated tests run the database code against a small stand-in written from the SQL file, not against a real Postgres. Doing steps 1 to 5 above is the real test.
