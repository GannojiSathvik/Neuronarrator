// A small in-memory stand-in for the supabase-js client, for tests only.
//
// It covers exactly what the app uses: the query builder calls on public.people and public.notes
// (select / insert / update / delete with eq, in, not-is-null, order, range, single) and email +
// password auth. It also enforces the rules written in
// supabase/migrations/20261012000000_people_and_notes.sql, so a test fails here for the same
// reason the real database would refuse the request:
//   - column defaults (id, user_id = the signed-in user, created_at, ...)
//   - descriptor is null or exactly 128 numbers; source is one of the four known values
//   - notes.person_id must be an existing person; deleting a person deletes their notes
//   - row level security: a user only sees and changes rows whose user_id is their own
// It is a model written by hand from that SQL file. It is not Postgres, and it proves nothing
// about how the real project is configured.

type Row = Record<string, unknown>;
type Table = "people" | "notes";
export interface FakeError { message: string; code?: string; status?: number }
interface Result { data: unknown; error: FakeError | null }
interface FakeSession { access_token: string; user: { id: string; email: string } }
type AuthListener = (event: string, session: FakeSession | null) => void;

const NOTE_SOURCES = ["note", "dictation", "sample", "sighting"];

/** Postgres returns timestamptz like "2026-10-12T09:00:00+00:00", not with a trailing "Z". */
const timestamp = (value: unknown): string => new Date(value as string).toISOString().replace("Z", "+00:00");

export function createFakeSupabase() {
  const tables: Record<Table, Row[]> = { people: [], notes: [] };
  const accounts = new Map<string, { id: string; password: string; confirmed: boolean }>();
  const listeners = new Set<AuthListener>();
  let session: FakeSession | null = null;
  let nextId = 1;
  let failure: FakeError | null = null;
  let failingTable: Table | null = null;
  let hang = false;
  /** How many requests reached each table: lets a test prove that something made no request. */
  const requests: Record<Table, number> = { people: 0, notes: 0 };

  const newId = () => `00000000-0000-4000-8000-${(nextId++).toString(16).padStart(12, "0")}`;
  const uid = () => session?.user.id ?? null;
  const emit = (event: string) => listeners.forEach((listener) => listener(event, session));

  /** Column defaults and constraints for one new or changed row. Returns an error or null. */
  const check = (table: Table, row: Row): FakeError | null => {
    if (table === "people") {
      if (typeof row.name !== "string") return { code: "23502", message: 'null value in column "name" violates not-null constraint' };
      const descriptor = row.descriptor;
      if (descriptor !== null && !(Array.isArray(descriptor) && descriptor.length === 128 && descriptor.every((n) => typeof n === "number")))
        return { code: "23514", message: 'new row for relation "people" violates check constraint "people_descriptor_128"' };
    } else {
      if (!tables.people.some((person) => person.id === row.person_id))
        return { code: "23503", message: 'insert or update on table "notes" violates foreign key constraint "notes_person_id_fkey"' };
      if (!NOTE_SOURCES.includes(row.source as string))
        return { code: "23514", message: 'new row for relation "notes" violates check constraint "notes_source_known"' };
    }
    // Row level security "with check": the row must be the signed-in user's own, and a note
    // must be about one of that user's own people.
    const ownsPerson = table === "people" || tables.people.some((person) => person.id === row.person_id && person.user_id === uid());
    if (!uid() || row.user_id !== uid() || !ownsPerson)
      return { code: "42501", message: `new row violates row-level security policy for table "${table}"` };
    return null;
  };

  const withDefaults = (table: Table, input: Row): Row => {
    const now = new Date().toISOString();
    const row: Row =
      table === "people"
        ? { id: newId(), user_id: uid(), relation: "", descriptor: null, last_seen: null, created_at: now, is_sample: false, ...input }
        : { id: newId(), user_id: uid(), title: "", body: "", occurred_at: now, created_at: now, source: "note", ...input };
    for (const column of ["created_at", "occurred_at", "last_seen"]) {
      if (row[column] != null) row[column] = timestamp(row[column]);
    }
    return row;
  };

  class Query implements PromiseLike<Result> {
    private action: "select" | "insert" | "update" | "delete" = "select";
    private payload: Row[] = [];
    private changes: Row = {};
    private filters: ((row: Row) => boolean)[] = [];
    private orders: { column: string; ascending: boolean }[] = [];
    private window: [number, number] | null = null;
    private returning = false;
    private one = false;

    constructor(private table: Table) {}

    select(_columns = "*") {
      if (this.action !== "select") this.returning = true;
      return this;
    }
    insert(rows: Row | Row[]) {
      this.action = "insert";
      this.payload = Array.isArray(rows) ? rows : [rows];
      return this;
    }
    update(changes: Row) {
      this.action = "update";
      this.changes = changes;
      return this;
    }
    delete() {
      this.action = "delete";
      return this;
    }
    eq(column: string, value: unknown) {
      this.filters.push((row) => row[column] === value);
      return this;
    }
    in(column: string, values: unknown[]) {
      this.filters.push((row) => values.includes(row[column]));
      return this;
    }
    not(column: string, operator: string, value: unknown) {
      if (operator !== "is" || value !== null) throw new Error("fakeSupabase: only .not(column, 'is', null) is modelled");
      this.filters.push((row) => row[column] !== null);
      return this;
    }
    order(column: string, options: { ascending?: boolean } = {}) {
      this.orders.push({ column, ascending: options.ascending !== false });
      return this;
    }
    range(from: number, to: number) {
      this.window = [from, to];
      return this;
    }
    single() {
      this.one = true;
      return this;
    }

    then<A = Result, B = never>(
      resolve?: ((value: Result) => A | PromiseLike<A>) | null,
      reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
    ): Promise<A | B> {
      const run = hang ? new Promise<Result>(() => undefined) : Promise.resolve().then(() => this.run());
      return run.then(resolve, reject);
    }

    private run(): Result {
      requests[this.table] += 1;
      if (failure && (!failingTable || failingTable === this.table)) return { data: null, error: failure };
      const rows = tables[this.table];
      // Row level security "using": only the signed-in user's rows exist as far as they can tell
      const visible = (row: Row) => uid() !== null && row.user_id === uid() && this.filters.every((filter) => filter(row));
      let affected: Row[];

      if (this.action === "insert") {
        const fresh = this.payload.map((input) => withDefaults(this.table, input));
        for (const row of fresh) {
          const problem = check(this.table, row);
          // One statement: a single bad row means none of them is stored
          if (problem) return { data: null, error: problem };
        }
        rows.push(...fresh);
        affected = fresh;
      } else if (this.action === "update") {
        const targets = rows.filter(visible);
        const changed = targets.map((row) => {
          const next = { ...row, ...this.changes };
          for (const column of ["created_at", "occurred_at", "last_seen"]) {
            if (this.changes[column] != null) next[column] = timestamp(next[column]);
          }
          return next;
        });
        for (const row of changed) {
          const problem = check(this.table, row);
          if (problem) return { data: null, error: problem };
        }
        targets.forEach((row, index) => Object.assign(row, changed[index]));
        affected = targets;
      } else if (this.action === "delete") {
        affected = rows.filter(visible);
        tables[this.table] = rows.filter((row) => !affected.includes(row));
        if (this.table === "people") {
          // on delete cascade
          const gone = new Set(affected.map((person) => person.id));
          tables.notes = tables.notes.filter((note) => !gone.has(note.person_id));
        }
      } else {
        affected = rows.filter(visible);
        for (const { column, ascending } of [...this.orders].reverse()) {
          affected = [...affected].sort((a, b) => {
            const left = a[column] as string;
            const right = b[column] as string;
            return (left < right ? -1 : left > right ? 1 : 0) * (ascending ? 1 : -1);
          });
        }
        if (this.window) affected = affected.slice(this.window[0], this.window[1] + 1);
      }

      if (this.action !== "select" && !this.returning) return { data: null, error: null };
      const copies = affected.map((row) => JSON.parse(JSON.stringify(row)) as Row);
      if (!this.one) return { data: copies, error: null };
      return copies.length === 1
        ? { data: copies[0], error: null }
        : { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } };
    }
  }

  const client = {
    from: (table: Table) => new Query(table),
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      onAuthStateChange(listener: AuthListener) {
        listeners.add(listener);
        // The real client reports the session it starts with, too
        queueMicrotask(() => listeners.has(listener) && listener("INITIAL_SESSION", session));
        return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
      },
      async signInWithPassword({ email, password }: { email: string; password: string }) {
        if (failure && !failingTable) return { data: { session: null, user: null }, error: failure };
        const account = accounts.get(email);
        if (!account || account.password !== password)
          return { data: { session: null, user: null }, error: { message: "Invalid login credentials", code: "invalid_credentials", status: 400 } };
        if (!account.confirmed)
          return { data: { session: null, user: null }, error: { message: "Email not confirmed", code: "email_not_confirmed", status: 400 } };
        session = { access_token: `token-${account.id}`, user: { id: account.id, email } };
        emit("SIGNED_IN");
        return { data: { session, user: session.user }, error: null };
      },
      async signUp({ email, password }: { email: string; password: string }) {
        if (failure && !failingTable) return { data: { session: null, user: null }, error: failure };
        if (accounts.has(email))
          return { data: { session: null, user: null }, error: { message: "User already registered", code: "user_already_exists", status: 422 } };
        const account = { id: newId(), password, confirmed: !fake.confirmEmail };
        accounts.set(email, account);
        const user = { id: account.id, email };
        // With "Confirm email" on, sign-up succeeds but gives no session
        if (!account.confirmed) return { data: { session: null, user }, error: null };
        session = { access_token: `token-${account.id}`, user };
        emit("SIGNED_IN");
        return { data: { session, user }, error: null };
      },
      async signOut(_options?: { scope?: string }) {
        session = null;
        emit("SIGNED_OUT");
        return { error: null };
      },
    },
  };

  const fake = {
    client,
    /** The stored rows of every user, for assertions. Tests read these; the app never can. */
    tables,
    requests,
    /** Whether new accounts must confirm their email before they can sign in. */
    confirmEmail: false,
    /** Sign a user in directly (creating the session without going through the form). */
    signInAs(userId: string, email = `${userId}@example.test`) {
      session = { access_token: `token-${userId}`, user: { id: userId, email } };
      emit("SIGNED_IN");
    },
    signOut() {
      session = null;
      emit("SIGNED_OUT");
    },
    /** Every request (or only those to `table`) fails with this error until it is set back to null. */
    failWith(error: FakeError | null, table: Table | null = null) {
      failure = error;
      failingTable = error ? table : null;
    },
    /** While true, requests to the tables never answer (a stalled network). */
    hang(value: boolean) {
      hang = value;
    },
    /** Back to an empty project with nobody signed in. */
    reset() {
      tables.people = [];
      tables.notes = [];
      accounts.clear();
      listeners.clear();
      session = null;
      nextId = 1;
      failure = null;
      failingTable = null;
      hang = false;
      requests.people = 0;
      requests.notes = 0;
      fake.confirmEmail = false;
    },
  };
  return fake;
}

/** One shared fake per test file: `vi.mock("@/integrations/supabase/client", ...)` hands out its client. */
export const fake = createFakeSupabase();
