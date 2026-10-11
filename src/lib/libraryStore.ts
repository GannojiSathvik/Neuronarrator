// The signed-in user's people and notes, held in memory.
//
// Why a copy in memory: face matching runs on every recognition pass and must not wait for the
// network, and the screens need to redraw when something changes. So the two Postgres tables are
// read once after sign-in, kept here, and every add/edit/delete updates this copy and tells the
// subscribers. Sign-out empties it.
import { supabase } from "@/integrations/supabase/client";
import { noteFromRow, personFromRow, type NoteRow, type PersonRow } from "./dbRows";
import type { FaceRecord } from "./faceRecord";
import type { ConversationMemory } from "./memory";

export interface LibrarySnapshot {
  status: "signed-out" | "loading" | "ready" | "error";
  userId: string | null;
  /** Ordered by name. */
  people: FaceRecord[];
  /** Every note including automatic sightings, newest conversation first. */
  notes: ConversationMemory[];
  /** Why the library could not be opened (status "error"). */
  error: string;
  /** A save or refresh that failed in the background; the app carries on from this copy. */
  warning: string;
}

const EMPTY: LibrarySnapshot = { status: "signed-out", userId: null, people: [], notes: [], error: "", warning: "" };

/** PostgREST returns at most 1000 rows per request by default, so the tables are read in pages. */
const PAGE_SIZE = 1000;
/** A database call that takes longer than this is treated as failed, so nothing waits forever. */
export const DB_TIMEOUT_MS = 12_000;

export const MESSAGES = {
  signedOut: "Sign in to use your memory library.",
  unreachable: "Could not reach the database. Check your connection and try again.",
  missingTables: "The database tables are missing. Run the SQL setup file first (see docs/POSTGRES_SETUP.md).",
  notAllowed: "The database refused this change. Sign in again and retry.",
  slow: "The database took too long to answer. Try again.",
  background: "A change could not be saved to the database. The app is still working from what it has loaded.",
};

interface DbFailure { message?: string; code?: string }

/** A short sentence a person can act on, from whatever the database or the network reported. */
export function describeDbError(error: unknown): string {
  const failure = (error ?? {}) as DbFailure;
  const message = String(failure.message ?? error ?? "");
  // 42P01: Postgres "relation does not exist". PGRST205: the API cannot find the table.
  if (failure.code === "42P01" || failure.code === "PGRST205" || /could not find the table|does not exist/i.test(message)) return MESSAGES.missingTables;
  // 42501: blocked by a row level security policy or a missing privilege
  if (failure.code === "42501" || /row-level security|permission denied/i.test(message)) return MESSAGES.notAllowed;
  if (/failed to fetch|networkerror|load failed|fetch failed/i.test(message)) return MESSAGES.unreachable;
  if (/too long/i.test(message)) return MESSAGES.slow;
  return message ? `The database reported a problem: ${message}` : MESSAGES.unreachable;
}

/** An error whose message is already safe to show and read aloud. `code` is the Postgres code. */
export class DbError extends Error {
  code?: string;
  constructor(cause: unknown) {
    super(describeDbError(cause));
    this.name = "DbError";
    this.code = (cause as DbFailure | null)?.code;
  }
}

/**
 * Run one supabase-js query: give up after DB_TIMEOUT_MS, and turn an error result into a thrown
 * DbError. supabase-js reports failures in `error` instead of throwing, which is easy to forget.
 */
export async function dbCall<T>(query: PromiseLike<{ data: T; error: DbFailure | null }>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DbError({ message: "The database took too long to answer." })), DB_TIMEOUT_MS);
  });
  try {
    const { data, error } = await Promise.race([Promise.resolve(query), timeout]);
    if (error) throw new DbError(error);
    return data;
  } catch (error) {
    throw error instanceof DbError ? error : new DbError(error);
  } finally {
    clearTimeout(timer);
  }
}

const byName = (a: FaceRecord, b: FaceRecord) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const newestFirst = (a: ConversationMemory, b: ConversationMemory) =>
  b.occurredAt.getTime() - a.occurredAt.getTime() || b.createdAt.getTime() - a.createdAt.getTime();

let snapshot: LibrarySnapshot = EMPTY;
const listeners = new Set<() => void>();
/** Goes up on every sign-in/out, so an answer for the previous user is thrown away. */
let generation = 0;
let loading: Promise<void> | null = null;
/** Goes up on every confirmed change, so a read that started before it is not trusted. */
let changes = 0;

const publish = (next: LibrarySnapshot) => {
  snapshot = next;
  listeners.forEach((listener) => {
    try {
      listener();
    } catch (error) {
      console.error("[Library] A subscriber failed:", error);
    }
  });
};

// Other tabs of this app in the same browser are told to read the database again after a change
// here. Not used under test (an open channel would keep the test process alive).
const channel =
  typeof BroadcastChannel !== "undefined" && import.meta.env.MODE !== "test"
    ? new BroadcastChannel("neuronarrator-library")
    : null;
if (channel) channel.onmessage = () => void libraryStore.refreshQuietly();
const tellOtherTabs = () => {
  try {
    channel?.postMessage("changed");
  } catch {
    // Another tab not hearing about it only means it shows older data until it refreshes
  }
};

/** Every row of one table that belongs to `userId`, oldest first, exactly as Postgres stores it. */
export async function readTable<Row>(table: "people" | "notes", userId: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const page = await dbCall(
      supabase
        .from(table)
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1),
    );
    rows.push(...((page ?? []) as Row[]));
    if (!page || page.length < PAGE_SIZE) return rows;
  }
}

async function load(userId: string, mine: number): Promise<void> {
  // A change saved while the tables were being read may be missing from what was read. Putting
  // that older answer in memory would hide the change, so the read is done again (a few times at
  // most; after that the latest answer is used).
  for (let attempt = 1; ; attempt++) {
    const changesAtStart = changes;
    const [people, notes] = await Promise.all([
      readTable<PersonRow>("people", userId),
      readTable<NoteRow>("notes", userId),
    ]);
    if (mine !== generation) return;
    if (changesAtStart !== changes && attempt < 3) continue;
    publish({
      status: "ready",
      userId,
      people: people.map(personFromRow).sort(byName),
      notes: notes.map(noteFromRow).sort(newestFirst),
      error: "",
      warning: "",
    });
    return;
  }
}

export const libraryStore = {
  getSnapshot: (): LibrarySnapshot => snapshot,

  /** Call `listener` after every change. Returns the function that stops it. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  /**
   * Sign-in, sign-out, or a different user. Empties the copy straight away (one user's people
   * must never be matched or shown for the next) and then reads the new user's rows.
   */
  setUser(userId: string | null): Promise<void> {
    if (userId === snapshot.userId && snapshot.status !== "error") return loading ?? Promise.resolve();
    generation += 1;
    loading = null;
    if (!userId) {
      publish(EMPTY);
      return Promise.resolve();
    }
    publish({ ...EMPTY, status: "loading", userId });
    return libraryStore.refreshQuietly();
  },

  /** Read both tables again. Throws a DbError when the database cannot be read. */
  reload(): Promise<void> {
    const { userId } = snapshot;
    if (!userId) return Promise.reject(new Error(MESSAGES.signedOut));
    const mine = generation;
    // Start after any read already under way, so this one reflects everything saved before it
    const earlier = loading ? loading.catch(() => undefined) : Promise.resolve();
    const run = earlier.then(() => load(userId, mine)).finally(() => {
      if (loading === run) loading = null;
    });
    loading = run;
    return run;
  },

  /**
   * reload() that never throws: a first load that fails becomes status "error"; a later refresh
   * that fails keeps the people and notes already in memory and sets `warning`.
   */
  async refreshQuietly(): Promise<void> {
    if (!snapshot.userId) return;
    const mine = generation;
    try {
      await libraryStore.reload();
    } catch (error) {
      console.error("[Library] Could not read the database:", error);
      if (mine !== generation) return;
      const message = error instanceof Error ? error.message : MESSAGES.unreachable;
      publish(
        snapshot.status === "ready"
          ? { ...snapshot, warning: message }
          : { ...snapshot, status: "error", error: message },
      );
    }
  },

  /**
   * Wait for the first load, then insist the library is usable. Every write goes through this,
   * so nothing is saved against a library that is signed out or failed to open.
   */
  async ready(): Promise<LibrarySnapshot> {
    if (loading) await loading.catch(() => undefined);
    if (snapshot.status === "signed-out") throw new Error(MESSAGES.signedOut);
    if (snapshot.status !== "ready") throw new Error(snapshot.error || MESSAGES.unreachable);
    return snapshot;
  },

  // ---- Applying a change the database has just confirmed ----------------------------------

  /** Add or replace people (matched by id). */
  putPeople(records: FaceRecord[]): void {
    changes += 1;
    const ids = new Set(records.map((record) => record.id));
    publish({
      ...snapshot,
      warning: "",
      people: [...snapshot.people.filter((person) => !ids.has(person.id)), ...records].sort(byName),
    });
    tellOtherTabs();
  },

  /** Remove people and, as the database's cascade does, their notes. */
  dropPeople(ids: string[]): void {
    changes += 1;
    const gone = new Set(ids);
    publish({
      ...snapshot,
      warning: "",
      people: snapshot.people.filter((person) => !gone.has(person.id)),
      notes: snapshot.notes.filter((note) => !gone.has(note.personId)),
    });
    tellOtherTabs();
  },

  /** Add or replace notes (matched by id). */
  putNotes(records: ConversationMemory[]): void {
    changes += 1;
    const ids = new Set(records.map((record) => record.id));
    publish({
      ...snapshot,
      warning: "",
      notes: [...snapshot.notes.filter((note) => !ids.has(note.id)), ...records].sort(newestFirst),
    });
    tellOtherTabs();
  },

  dropNotes(ids: string[]): void {
    changes += 1;
    const gone = new Set(ids);
    publish({ ...snapshot, warning: "", notes: snapshot.notes.filter((note) => !gone.has(note.id)) });
    tellOtherTabs();
  },

  /**
   * Change one person in memory only, before (or without) the database answering. Used for
   * "last seen", which the camera loop must not wait for.
   */
  patchPersonLocally(id: string, changes: Partial<FaceRecord>): void {
    if (!snapshot.people.some((person) => person.id === id)) return;
    publish({
      ...snapshot,
      people: snapshot.people.map((person) => (person.id === id ? { ...person, ...changes } : person)),
    });
  },

  /** A save that was not waited for has failed: log it and show a message; never throw. */
  reportBackgroundFailure(what: string, error: unknown): void {
    console.error(`[Library] ${what} failed:`, error);
    if (snapshot.status !== "ready" || snapshot.warning === MESSAGES.background) return;
    publish({ ...snapshot, warning: MESSAGES.background });
  },
};
