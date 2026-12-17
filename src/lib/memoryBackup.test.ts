import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "./faceDatabase";
import { exportLibrary, previewBackup, restoreBackup } from "./memoryBackup";
import { memoryRepository } from "./memoryRepository";

const date = new Date("2025-01-01");
const person = { id: 1, name: "Anu", relation: "Friend", isSample: false };
const note = {
  id: 1,
  personId: 1,
  title: "Visit",
  body: "Garden",
  source: "note",
  createdAt: date,
  occurredAt: date,
};
const backup = {
  version: 1,
  exportedAt: date,
  people: [person],
  memories: [note],
};

beforeEach(async () => {
  await db.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

it("remaps colliding IDs and keeps namesakes separate across concurrent restores", async () => {
  const original = await memoryRepository.addPerson("Anu", "Friend");
  const text = JSON.stringify(backup);
  await Promise.all([restoreBackup(text), restoreBackup(text)]);
  const people = await db.faces.toArray();
  expect(people).toHaveLength(2);
  const imported = people.find((row) => row.id !== original);
  expect(await db.memories.toArray()).toEqual([
    { ...note, personId: imported.id },
  ]);
  expect((await previewBackup(text)).skipped).toBe(1);
});

it.each([
  { version: 2 },
  { people: [{ ...person, descriptor: [0.2] }] },
  { people: [person, person] },
  { memories: [note, note] },
  { memories: [{ ...note, occurredAt: "yesterday" }] },
  { memories: [{ ...note, personId: 2 }] },
  { memories: [{ ...note, body: " " }] },
])("rejects invalid imports without writes %j", async (changes) => {
  await expect(
    restoreBackup(JSON.stringify({ ...backup, ...changes })),
  ).rejects.toThrow();
  expect(await db.faces.count()).toBe(0);
  expect(await db.memories.count()).toBe(0);
});

it("rolls back the inserted person if adding the note fails", async () => {
  vi.spyOn(db.memories, "bulkAdd").mockRejectedValueOnce(
    new Error("Quota exceeded"),
  );
  await expect(restoreBackup(JSON.stringify(backup))).rejects.toThrow(
    "Quota exceeded",
  );
  expect(await db.faces.count()).toBe(0);
});

it("omits biometric descriptors on export", async () => {
  const text = exportLibrary(
    [
      {
        ...person,
        relation: "Friend",
        descriptor: new Float32Array(128),
        createdAt: date,
        lastSeen: date,
      },
    ],
    [],
  );
  expect(JSON.parse(text).people).toEqual([person]);
  await restoreBackup(text);
  expect((await db.faces.toArray())[0].descriptor).toBeUndefined();
});

it("keeps later edits intact when the same backup is restored again", async () => {
  const text = JSON.stringify(backup);
  await restoreBackup(text);
  const [saved] = await db.memories.toArray();
  await db.memories.update(saved.id, { body: "New details" });
  expect(await restoreBackup(text)).toBe(0);
  expect(await db.memories.count()).toBe(1);
  expect((await db.memories.get(saved.id)).body).toBe("New details");
});
