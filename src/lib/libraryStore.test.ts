import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fakeSupabase")).fake.client,
}));

import { fake } from "@/test/fakeSupabase";
import { faceDB } from "./faceDatabase";
import { DB_TIMEOUT_MS, libraryStore, MESSAGES } from "./libraryStore";
import { memoryRepository } from "./memoryRepository";

const USER = "user-a";
const face = (value: number) => new Float32Array(128).fill(value);
const names = () => libraryStore.getSnapshot().people.map((person) => person.name);

/** A row put straight into the database, as if saved from another device. */
const storedPerson = (name: string, userId = USER) => ({
  id: `00000000-0000-4000-9000-${String(fake.tables.people.length + 1).padStart(12, "0")}`,
  user_id: userId,
  name,
  relation: "Friend",
  descriptor: null,
  last_seen: null,
  created_at: `2026-01-01T00:00:${String(fake.tables.people.length % 60).padStart(2, "0")}+00:00`,
  is_sample: false,
});

beforeEach(async () => {
  await libraryStore.setUser(null);
  fake.reset();
  fake.signInAs(USER);
});

describe("loading the signed-in user's library", () => {
  it("is empty and signed out before anyone signs in", () => {
    expect(libraryStore.getSnapshot()).toMatchObject({ status: "signed-out", userId: null, people: [], notes: [] });
  });

  it("reads the user's people and notes once, sorted for the screens", async () => {
    fake.tables.people.push(storedPerson("Meera"), storedPerson("Arjun"), storedPerson("Someone else's", "user-b"));
    const [meera] = fake.tables.people;
    fake.tables.notes.push(
      { id: "n-old", user_id: USER, person_id: meera.id, title: "Old", body: "x", occurred_at: "2020-01-01T00:00:00+00:00", created_at: "2020-01-01T00:00:00+00:00", source: "note" },
      { id: "n-new", user_id: USER, person_id: meera.id, title: "New", body: "x", occurred_at: "2024-01-01T00:00:00+00:00", created_at: "2024-01-01T00:00:00+00:00", source: "note" },
    );
    const loading = libraryStore.setUser(USER);
    expect(libraryStore.getSnapshot().status).toBe("loading");
    await loading;
    expect(libraryStore.getSnapshot().status).toBe("ready");
    expect(names()).toEqual(["Arjun", "Meera"]);
    expect(libraryStore.getSnapshot().notes.map((note) => note.title)).toEqual(["New", "Old"]);
    // One request per table; signing in again as the same user does not read again
    expect(fake.requests).toEqual({ people: 1, notes: 1 });
    await libraryStore.setUser(USER);
    expect(fake.requests).toEqual({ people: 1, notes: 1 });
  });

  it("reads tables larger than one page of 1000 rows", async () => {
    for (let index = 0; index < 1001; index++) fake.tables.people.push(storedPerson(`Person ${index}`));
    await libraryStore.setUser(USER);
    expect(libraryStore.getSnapshot().people).toHaveLength(1001);
    expect(fake.requests.people).toBe(2);
  });

  it("empties the copy on sign-out and never shows one user's people to the next", async () => {
    fake.tables.people.push(storedPerson("Arjun"), storedPerson("Private to B", "user-b"));
    await libraryStore.setUser(USER);
    expect(names()).toEqual(["Arjun"]);
    fake.signOut();
    await libraryStore.setUser(null);
    expect(libraryStore.getSnapshot()).toMatchObject({ status: "signed-out", people: [], notes: [] });
    fake.signInAs("user-b");
    const loading = libraryStore.setUser("user-b");
    // Nothing of the previous user is visible while the next user's rows are on their way
    expect(names()).toEqual([]);
    await loading;
    expect(names()).toEqual(["Private to B"]);
  });

  it("throws away an answer that arrives after the user has changed", async () => {
    fake.tables.people.push(storedPerson("Arjun"));
    const first = libraryStore.setUser(USER);
    await libraryStore.setUser(null);
    await first;
    expect(libraryStore.getSnapshot()).toMatchObject({ status: "signed-out", people: [] });
  });
});

describe("the people cache follows every change", () => {
  beforeEach(() => libraryStore.setUser(USER));

  it("tells subscribers after an add, an edit and a delete, without reading the tables again", async () => {
    const listener = vi.fn();
    const stop = libraryStore.subscribe(listener);
    const before = { ...fake.requests };

    const id = await memoryRepository.addPerson("Arjun", "Friend");
    expect(names()).toEqual(["Arjun"]);
    expect(listener).toHaveBeenCalledTimes(1);

    await faceDB.enrollFace(id, face(0.1));
    expect(faceDB.cachedFaces()[0].descriptor).toHaveLength(128);
    expect(listener).toHaveBeenCalledTimes(2);

    const note = await memoryRepository.saveMemory({ personId: id, title: "Hi", body: "Hello.", occurredAt: new Date("2020-01-01"), source: "note" });
    expect(libraryStore.getSnapshot().notes.map((memory) => memory.id)).toEqual([note]);
    expect(listener).toHaveBeenCalledTimes(3);

    await memoryRepository.deletePerson(id);
    expect(libraryStore.getSnapshot()).toMatchObject({ people: [], notes: [] });
    expect(listener).toHaveBeenCalledTimes(4);

    // Four writes, no extra reads of the whole tables
    expect(fake.requests.people + fake.requests.notes).toBe(before.people + before.notes + 4);

    stop();
    await memoryRepository.addPerson("Meera", "Family");
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it("gives face matching the new person on the very next read", async () => {
    expect(faceDB.cachedFaces()).toEqual([]);
    await memoryRepository.addPerson("Arjun", "Friend", face(0.1));
    expect(faceDB.cachedFaces().map((person) => person.name)).toEqual(["Arjun"]);
    await faceDB.clearAllFaces();
    expect(faceDB.cachedFaces().filter((person) => person.descriptor)).toEqual([]);
  });

  it("picks up a change made on another device when asked to refresh", async () => {
    fake.tables.people.push(storedPerson("Added elsewhere"));
    expect(names()).toEqual([]);
    await libraryStore.refreshQuietly();
    expect(names()).toEqual(["Added elsewhere"]);
  });

  it("does not let a read that started before a save hide that save", async () => {
    // The refresh's read is already under way when a save is confirmed. The row reaches the
    // database just too late to be in that read's answer, so the tables are read once more.
    const row = storedPerson("Saved mid-read");
    const before = fake.requests.people;
    const refresh = libraryStore.refreshQuietly();
    await Promise.resolve();
    await Promise.resolve();
    queueMicrotask(() => fake.tables.people.push(row));
    libraryStore.putPeople([{ id: row.id, name: row.name, relation: "Friend", lastSeen: new Date(), createdAt: new Date() }]);
    await refresh;
    expect(names()).toEqual(["Saved mid-read"]);
    expect(fake.requests.people).toBe(before + 2);
  });
});

describe("when the database cannot be read", () => {
  // These failures are logged on purpose; keep the test output readable
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    return () => vi.restoreAllMocks();
  });

  it("reports an error instead of throwing, and recovers on the next sign-in attempt", async () => {
    fake.failWith({ message: "TypeError: Failed to fetch" });
    await expect(libraryStore.setUser(USER)).resolves.toBeUndefined();
    expect(libraryStore.getSnapshot()).toMatchObject({ status: "error", error: MESSAGES.unreachable, people: [] });
    await expect(libraryStore.ready()).rejects.toThrow(MESSAGES.unreachable);
    fake.failWith(null);
    await libraryStore.setUser(USER);
    expect(libraryStore.getSnapshot().status).toBe("ready");
  });

  it("says so when the tables have not been created yet", async () => {
    fake.failWith({ code: "PGRST205", message: "Could not find the table 'public.people' in the schema cache" });
    await libraryStore.setUser(USER);
    expect(libraryStore.getSnapshot().error).toBe(MESSAGES.missingTables);
  });

  it("keeps the people already loaded when a later refresh fails, with a warning", async () => {
    fake.tables.people.push(storedPerson("Arjun"));
    await libraryStore.setUser(USER);
    fake.failWith({ message: "TypeError: Failed to fetch" });
    await libraryStore.refreshQuietly();
    expect(libraryStore.getSnapshot()).toMatchObject({ status: "ready", warning: MESSAGES.unreachable });
    expect(names()).toEqual(["Arjun"]);
    // The next save that works clears the warning
    fake.failWith(null);
    await memoryRepository.addPerson("Meera", "Family");
    expect(libraryStore.getSnapshot().warning).toBe("");
  });

  it("gives up on a database that never answers", async () => {
    vi.useFakeTimers();
    try {
      fake.hang(true);
      const loading = libraryStore.setUser(USER);
      await vi.advanceTimersByTimeAsync(DB_TIMEOUT_MS + 1);
      await loading;
      expect(libraryStore.getSnapshot()).toMatchObject({ status: "error", error: MESSAGES.slow });
    } finally {
      vi.useRealTimers();
    }
  });

  it("records a failed background save as a warning without throwing", async () => {
    await libraryStore.setUser(USER);
    libraryStore.reportBackgroundFailure("Saving a sighting", new Error("offline"));
    expect(libraryStore.getSnapshot()).toMatchObject({ status: "ready", warning: MESSAGES.background });
  });
});
