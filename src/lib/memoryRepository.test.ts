import { beforeEach, describe, expect, it, vi } from "vitest";

// The repository talks to an in-memory fake of the supabase client that enforces the same
// rules as the SQL migration (see src/test/fakeSupabase.ts). No test reaches a real database.
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fakeSupabase")).fake.client,
}));

import { fake } from "@/test/fakeSupabase";
import { faceDB } from "./faceDatabase";
import { libraryStore } from "./libraryStore";
import { memoryRepository as repository } from "./memoryRepository";

const USER = "user-a";
const OTHER_USER = "user-b";

const input = (personId: string, title = "Coffee together") => ({
  personId,
  title,
  body: "We talked about the weekend.",
  occurredAt: new Date("2020-01-01"),
  source: "note" as const,
});
const face = (value: number) => new Float32Array(128).fill(value);

/** Sign in as `userId` and load that user's library, as AuthProvider does in the app. */
const signIn = async (userId: string) => {
  fake.signInAs(userId);
  await libraryStore.setUser(userId);
};
/** Throw away everything in memory and read the database again, like a page reload. */
const reopen = async () => {
  await libraryStore.setUser(null);
  await libraryStore.setUser(USER);
};
const personRow = (id: string) => fake.tables.people.find((row) => row.id === id);
const noteRow = (id: string) => fake.tables.notes.find((row) => row.id === id);
const notesOf = (personId: string) => fake.tables.notes.filter((row) => row.person_id === personId);

beforeEach(async () => {
  await libraryStore.setUser(null);
  fake.reset();
  await signIn(USER);
});

describe("adding a person with a face photo", () => {
  it("stores the descriptor on the same row as the name", async () => {
    const id = await repository.addPerson(" Arjun ", "Friend", face(0.1));
    const person = personRow(id);
    expect(person?.name).toBe("Arjun");
    expect(person?.user_id).toBe(USER);
    expect(person?.descriptor).toEqual(Array.from(face(0.1)));
    expect(await faceDB.getFaceCount()).toBe(1);
  });

  it("still adds a person without a photo", async () => {
    const id = await repository.addPerson("Meera", "Family");
    expect(personRow(id)?.descriptor).toBeNull();
    expect(await faceDB.getFaceCount()).toBe(0);
  });

  it("rejects an invalid descriptor and leaves no person behind", async () => {
    await expect(
      repository.addPerson("Arjun", "Friend", new Float32Array(64).fill(0.1)),
    ).rejects.toThrow("Invalid face descriptor.");
    const broken = face(0.1);
    broken[5] = Number.NaN;
    await expect(
      repository.addPerson("Arjun", "Friend", broken),
    ).rejects.toThrow("Invalid face descriptor.");
    expect(fake.tables.people).toHaveLength(0);
  });

  it("refuses a face that already belongs to a saved person", async () => {
    await repository.addPerson("Arjun", "Friend", face(0.1));
    // 128 values each 0.01 apart: distance 0.113, well inside the 0.55 threshold
    await expect(
      repository.addPerson("Someone else", "Colleague", face(0.11)),
    ).rejects.toThrow("This face is already saved as Arjun.");
    expect(fake.tables.people).toHaveLength(1);
  });

  it("accepts a clearly different face", async () => {
    await repository.addPerson("Arjun", "Friend", face(0.1));
    await repository.addPerson("Meera", "Family", face(0.3));
    expect(await faceDB.getFaceCount()).toBe(2);
  });

  it("saves a stranger from the camera with the same 128-number rule", async () => {
    const id = await faceDB.addFace("Ronit", face(0.2), "Friend");
    expect(personRow(id)).toMatchObject({ name: "Ronit", relation: "Friend", is_sample: false });
    await expect(faceDB.addFace("Bad", new Float32Array(3), "Friend")).rejects.toThrow("Invalid face descriptor.");
    expect(fake.tables.people).toHaveLength(1);
  });
});

describe("memory persistence in Postgres", () => {
  it("loads a row that is already in the database with its id and descriptor unchanged", async () => {
    // Replaces the old IndexedDB upgrade test: data that exists before this session opens
    // (saved on another device, or in an earlier session) must come back intact and be usable.
    const descriptor = Array.from(new Float32Array(128).fill(0.1));
    fake.tables.people.push({
      id: "00000000-0000-4000-8000-00000000abcd",
      user_id: USER,
      name: "Existing friend",
      relation: "Friend",
      descriptor,
      last_seen: "2020-01-01T00:00:00+00:00",
      created_at: "2020-01-01T00:00:00+00:00",
      is_sample: false,
    });
    await reopen();
    const person = (await faceDB.getAllFaces()).find((candidate) => candidate.name === "Existing friend");
    expect(person?.id).toBe("00000000-0000-4000-8000-00000000abcd");
    expect(person?.descriptor).toBeInstanceOf(Float32Array);
    expect(Array.from(person!.descriptor!)).toEqual(descriptor);
    expect(person?.lastSeen).toEqual(new Date("2020-01-01T00:00:00Z"));
    await repository.saveMemory(input(person!.id));
    expect(notesOf(person!.id)).toHaveLength(1);
  });

  it("persists an edited memory across a reload", async () => {
    const person = await repository.addPerson("Arjun", "Friend");
    const id = await repository.saveMemory(input(person));
    await repository.saveMemory(
      { ...input(person), body: "The walk is on Sunday." },
      id,
    );
    await reopen();
    expect(noteRow(id)?.body).toBe("The walk is on Sunday.");
    expect((await repository.latestMemory(person))?.body).toBe("The walk is on Sunday.");
    expect(fake.tables.notes).toHaveLength(1);
  });

  it("rejects orphan notes and moving an existing note to another person", async () => {
    await expect(repository.saveMemory(input("00000000-0000-4000-8000-000000000099"))).rejects.toThrow(
      "person was removed",
    );
    const first = await repository.addPerson("Arjun", "Friend");
    const second = await repository.addPerson("Meera", "Family");
    const id = await repository.saveMemory(input(first));
    await expect(repository.saveMemory(input(second), id)).rejects.toThrow(
      "no longer available",
    );
    expect(noteRow(id)?.person_id).toBe(first);
  });

  it("reports a person deleted elsewhere instead of saving an orphan note", async () => {
    const person = await repository.addPerson("Arjun", "Friend");
    // Deleted from another device: this tab's copy still lists the person
    fake.tables.people = [];
    await expect(repository.saveMemory(input(person))).rejects.toThrow("person was removed");
    expect(fake.tables.notes).toHaveLength(0);
  });

  it("finds a person's most recent note by date, ignoring other people", async () => {
    const first = await repository.addPerson("Arjun", "Friend");
    const second = await repository.addPerson("Meera", "Family");
    expect(await repository.latestMemory(first)).toBeUndefined();
    await repository.saveMemory({ ...input(first, "Newest"), occurredAt: new Date("2021-06-01") });
    await repository.saveMemory({ ...input(first, "Oldest"), occurredAt: new Date("2019-01-01") });
    await repository.saveMemory({ ...input(second, "Other person"), occurredAt: new Date("2022-01-01") });
    expect((await repository.latestMemory(first))?.title).toBe("Newest");
  });

  it("deletes only the selected person and their notes", async () => {
    const first = await repository.addPerson("Arjun", "Friend");
    const second = await repository.addPerson("Meera", "Family");
    await repository.saveMemory(input(first));
    await repository.saveMemory(input(first, "Another memory"));
    await repository.saveMemory(input(second));
    await repository.deletePerson(first);
    expect(personRow(first)).toBeUndefined();
    expect(notesOf(first)).toHaveLength(0);
    expect(notesOf(second)).toHaveLength(1);
    // The copy in memory follows without a reload
    const { people, notes } = libraryStore.getSnapshot();
    expect(people.map((person) => person.id)).toEqual([second]);
    expect(notes.map((note) => note.personId)).toEqual([second]);
  });

  it("deletes one note and leaves the rest", async () => {
    const person = await repository.addPerson("Arjun", "Friend");
    const first = await repository.saveMemory(input(person, "First"));
    await repository.saveMemory(input(person, "Second"));
    await repository.deleteMemory(first);
    expect(fake.tables.notes.map((row) => row.title)).toEqual(["Second"]);
    expect(libraryStore.getSnapshot().notes.map((note) => note.title)).toEqual(["Second"]);
  });

  it("links a face to an existing profile and forgets faces without deleting notes", async () => {
    const person = await repository.addPerson("Arjun", "Friend");
    await repository.saveMemory(input(person));
    expect(await faceDB.enrollFace(person, new Float32Array(128))).toBe(person);
    expect(fake.tables.people).toHaveLength(1);
    expect(personRow(person)?.descriptor).toHaveLength(128);
    await faceDB.clearAllFaces();
    expect(personRow(person)?.descriptor).toBeNull();
    expect(faceDB.cachedFaces()[0].descriptor).toBeUndefined();
    expect(fake.tables.notes).toHaveLength(1);
  });

  it("creates an idempotent fictional sample with no fake biometric records", async () => {
    const [first, second] = await Promise.all([
      repository.seedSampleStory(),
      repository.seedSampleStory(),
    ]);
    expect(first).toBe(second);
    expect(await repository.seedSampleStory()).toBe(first);
    expect(fake.tables.people).toHaveLength(3);
    expect(fake.tables.notes).toHaveLength(5);
    expect(fake.tables.people.every((person) => person.descriptor === null && person.is_sample === true)).toBe(true);
    expect(personRow(first)?.name).toBe("Arjun Mehta");
    await expect(
      faceDB.enrollFace(first, new Float32Array(128)),
    ).rejects.toThrow("real person");
  });

  it("leaves no half-made sample story when the notes cannot be saved", async () => {
    fake.failWith({ message: "TypeError: Failed to fetch" }, "notes");
    await expect(repository.seedSampleStory()).rejects.toThrow("Could not reach the database");
    fake.failWith(null);
    expect(fake.tables.people).toHaveLength(0);
    expect(libraryStore.getSnapshot().people).toHaveLength(0);
  });

  it("removes sample data while preserving user-written notes on a sample person", async () => {
    const person = await repository.seedSampleStory();
    await repository.saveMemory(input(person, "My own note"));
    await repository.removeSamples();
    expect(fake.tables.people).toHaveLength(1);
    expect(personRow(person)?.is_sample).toBe(false);
    expect(fake.tables.notes.map((memory) => memory.title)).toEqual(["My own note"]);
    const { people, notes } = libraryStore.getSnapshot();
    expect(people.map((candidate) => [candidate.id, !!candidate.isSample])).toEqual([[person, false]]);
    expect(notes.map((note) => note.title)).toEqual(["My own note"]);
  });

  it("rejects an unknown note source but accepts a sighting", async () => {
    const person = await repository.addPerson("Arjun", "Friend");
    await expect(
      repository.saveMemory({ ...input(person), source: "made-up" as never }),
    ).rejects.toThrow("Invalid note source");
    const id = await repository.saveSighting(person, new Date("2025-10-10T16:12:00"));
    expect(noteRow(id)).toMatchObject({
      source: "sighting",
      body: "Seen at 4:12 PM on 10 Oct 2025.",
    });
  });

  it("never uses a sighting as the 'Last time' reminder", async () => {
    const person = await repository.addPerson("Arjun", "Friend");
    await repository.saveMemory({ ...input(person, "Written"), occurredAt: new Date("2020-01-01") });
    await repository.saveSighting(person, new Date("2021-01-01"));
    expect((await repository.latestMemory(person))?.title).toBe("Written");
  });

  it("finds notes relevant to a question for each person, with the latest sighting", async () => {
    const arjun = await repository.addPerson("Arjun", "Friend");
    const meera = await repository.addPerson("Meera", "Family");
    await repository.saveMemory({ ...input(arjun, "Book"), body: "Arjun recommended The Alchemist.", occurredAt: new Date("2020-01-01") });
    await repository.saveMemory({ ...input(arjun, "Run"), body: "We went for a run.", occurredAt: new Date("2021-01-01") });
    await repository.saveMemory({ ...input(meera, "Lunch"), body: "Meera recommended a book too.", occurredAt: new Date("2021-01-01") });
    await repository.saveSighting(arjun, new Date("2022-01-01T09:05:00"));
    const notes = await repository.notesForQuestion([arjun, "00000000-0000-4000-8000-000000000099"], "which book did he recommend?");
    expect(notes).toHaveLength(1);
    expect(notes[0].name).toBe("Arjun");
    expect(notes[0].notes).toEqual([
      "1 Jan 2020 — Book: Arjun recommended The Alchemist.",
      "Last recorded sighting: Seen at 9:05 AM on 1 Jan 2022.",
    ]);
  });
});

describe("what the camera loop reads never waits for the database", () => {
  it("answers the latest note and the notes for a question from memory, with no request", async () => {
    const person = await repository.addPerson("Arjun", "Friend");
    await repository.saveMemory({ ...input(person, "Book"), body: "Arjun recommended The Alchemist." });
    const before = { ...fake.requests };
    // Even with the network stalled, both answers come back
    fake.hang(true);
    expect((await repository.latestMemory(person))?.title).toBe("Book");
    expect(await repository.notesForQuestion([person], "which book?")).toHaveLength(1);
    expect(faceDB.cachedFaces()).toHaveLength(1);
    expect(fake.requests).toEqual(before);
  });

  it("marks a person as seen in memory at once and writes the database at most once a minute", async () => {
    vi.useFakeTimers({ now: new Date("2026-10-12T10:00:00Z") });
    try {
      const person = await repository.addPerson("Arjun", "Friend", face(0.1));
      vi.setSystemTime(new Date("2026-10-12T11:00:00Z"));
      const before = fake.requests.people;
      const write = faceDB.updateLastSeen(person);
      // Already visible in memory before the database has answered
      expect(faceDB.cachedFaces()[0].lastSeen).toEqual(new Date("2026-10-12T11:00:00Z"));
      await write;
      expect(personRow(person)?.last_seen).toBe("2026-10-12T11:00:00.000+00:00");
      vi.setSystemTime(new Date("2026-10-12T11:00:30Z"));
      await faceDB.updateLastSeen(person);
      expect(fake.requests.people).toBe(before + 1);
      expect(faceDB.cachedFaces()[0].lastSeen).toEqual(new Date("2026-10-12T11:00:30Z"));
      vi.setSystemTime(new Date("2026-10-12T11:01:01Z"));
      await faceDB.updateLastSeen(person);
      expect(fake.requests.people).toBe(before + 2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("when the database fails", () => {
  it("throws a readable error and leaves the copy in memory as it was", async () => {
    const person = await repository.addPerson("Arjun", "Friend");
    fake.failWith({ message: "TypeError: Failed to fetch" });
    await expect(repository.addPerson("Meera", "Family")).rejects.toThrow("Could not reach the database");
    await expect(repository.saveMemory(input(person))).rejects.toThrow("Could not reach the database");
    await expect(repository.deletePerson(person)).rejects.toThrow("Could not reach the database");
    await expect(faceDB.clearAllFaces()).rejects.toThrow("Could not reach the database");
    fake.failWith(null);
    expect(libraryStore.getSnapshot().people.map((candidate) => candidate.name)).toEqual(["Arjun"]);
    expect(fake.tables.people).toHaveLength(1);
  });

  it("explains missing tables in plain words", async () => {
    fake.failWith({ code: "PGRST205", message: "Could not find the table 'public.people' in the schema cache" });
    await expect(repository.addPerson("Meera", "Family")).rejects.toThrow("database tables are missing");
  });

  it("refuses to save while signed out", async () => {
    fake.signOut();
    await libraryStore.setUser(null);
    await expect(repository.addPerson("Meera", "Family")).rejects.toThrow("Sign in");
    expect(fake.tables.people).toHaveLength(0);
  });
});

describe("row level security (as modelled by the fake)", () => {
  it("keeps one user's people and notes invisible and untouchable for another", async () => {
    const arjun = await repository.addPerson("Arjun", "Friend", face(0.1));
    const note = await repository.saveMemory(input(arjun));

    await libraryStore.setUser(null);
    await signIn(OTHER_USER);
    expect(await faceDB.getAllFaces()).toEqual([]);
    expect(libraryStore.getSnapshot().notes).toEqual([]);
    // The same face is not a duplicate for a different user: they cannot see the first one
    await repository.addPerson("Arjun again", "Friend", face(0.1));
    // Knowing the ids does not help
    await expect(repository.saveMemory(input(arjun))).rejects.toThrow("person was removed");
    await repository.deletePerson(arjun);
    await repository.deleteMemory(note);
    await faceDB.clearAllFaces();
    expect(personRow(arjun)?.descriptor).toHaveLength(128);
    expect(noteRow(note)).toBeDefined();
    expect(fake.tables.notes).toHaveLength(1);
  });
});
