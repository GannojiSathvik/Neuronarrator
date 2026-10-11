import { describe, expect, it } from "vitest";
import {
  descriptorFromRow,
  descriptorToRow,
  noteFromRow,
  noteToInsert,
  noteToUpdate,
  personFromRow,
  personToInsert,
  personToUpdate,
  type NoteRow,
  type PersonRow,
} from "./dbRows";

const personRow: PersonRow = {
  id: "11111111-1111-4111-8111-111111111111",
  user_id: "22222222-2222-4222-8222-222222222222",
  name: "Arjun",
  relation: "Friend",
  descriptor: Array.from({ length: 128 }, (_, index) => index / 1000),
  last_seen: "2026-10-10T16:12:00+00:00",
  created_at: "2026-10-01T09:00:00.123456+00:00",
  is_sample: false,
};

const noteRow: NoteRow = {
  id: "33333333-3333-4333-8333-333333333333",
  user_id: personRow.user_id,
  person_id: personRow.id,
  title: "Coffee",
  body: "We met at the café.",
  occurred_at: "2026-10-09T08:30:00+00:00",
  created_at: "2026-10-09T08:31:00+00:00",
  source: "dictation",
};

describe("people: Postgres row to app shape", () => {
  it("turns snake_case, ISO strings and a number list into camelCase, Dates and a Float32Array", () => {
    const person = personFromRow(personRow);
    expect(person.id).toBe(personRow.id);
    expect(person.name).toBe("Arjun");
    expect(person.relation).toBe("Friend");
    expect(person.lastSeen).toEqual(new Date("2026-10-10T16:12:00Z"));
    expect(person.createdAt.toISOString()).toBe("2026-10-01T09:00:00.123Z");
    expect(person.descriptor).toBeInstanceOf(Float32Array);
    expect(person.descriptor).toHaveLength(128);
    expect(person.descriptor![5]).toBeCloseTo(0.005);
    expect(person.isSample).toBeUndefined();
    // The owner is the database's business: it never reaches the app shape
    expect(person).not.toHaveProperty("user_id");
    expect(person).not.toHaveProperty("userId");
  });

  it("leaves the descriptor out when the row has no face", () => {
    const person = personFromRow({ ...personRow, descriptor: null });
    expect(person).not.toHaveProperty("descriptor");
  });

  it("ignores a stored descriptor that is not 128 finite numbers", () => {
    expect(descriptorFromRow([0.1, 0.2])).toBeUndefined();
    expect(descriptorFromRow(Array(128).fill(Number.NaN))).toBeUndefined();
    expect(descriptorFromRow(null)).toBeUndefined();
    expect(personFromRow({ ...personRow, descriptor: [1, 2, 3] })).not.toHaveProperty("descriptor");
  });

  it("uses the creation time when the person has never been seen, and a known relation", () => {
    const person = personFromRow({ ...personRow, last_seen: null, relation: "", is_sample: true });
    expect(person.lastSeen).toEqual(person.createdAt);
    expect(person.relation).toBe("Acquaintance");
    expect(person.isSample).toBe(true);
  });
});

describe("people: app shape to Postgres row", () => {
  it("builds an insert without id or user_id, which the database fills in", () => {
    const descriptor = new Float32Array(128).fill(0.25);
    const row = personToInsert({
      name: "Meera",
      relation: "Family",
      descriptor,
      createdAt: new Date("2026-10-01T09:00:00Z"),
      lastSeen: new Date("2026-10-02T09:00:00Z"),
    });
    expect(row).toEqual({
      name: "Meera",
      relation: "Family",
      descriptor: Array(128).fill(0.25),
      created_at: "2026-10-01T09:00:00.000Z",
      last_seen: "2026-10-02T09:00:00.000Z",
      is_sample: false,
    });
    expect(Array.isArray(row.descriptor)).toBe(true);
    expect(row).not.toHaveProperty("id");
    expect(row).not.toHaveProperty("user_id");
  });

  it("stores no face as null and marks a sample person", () => {
    expect(personToInsert({ name: "Priya", relation: "Colleague", isSample: true })).toEqual({
      name: "Priya",
      relation: "Colleague",
      descriptor: null,
      is_sample: true,
    });
  });

  it("refuses a descriptor that is not 128 finite numbers", () => {
    expect(() => descriptorToRow(new Float32Array(64))).toThrow("Invalid face descriptor.");
    const broken = new Float32Array(128);
    broken[3] = Number.POSITIVE_INFINITY;
    expect(() => personToInsert({ name: "X", relation: "Friend", descriptor: broken })).toThrow("Invalid face descriptor.");
  });

  it("builds an update with only the columns that change", () => {
    expect(personToUpdate({ lastSeen: new Date("2026-10-02T09:00:00Z") })).toEqual({ last_seen: "2026-10-02T09:00:00.000Z" });
    expect(personToUpdate({ descriptor: null })).toEqual({ descriptor: null });
    expect(personToUpdate({ isSample: false, name: "Asha" })).toEqual({ is_sample: false, name: "Asha" });
  });

  it("gives back the same face after a round trip through a row", () => {
    const descriptor = Float32Array.from({ length: 128 }, (_, index) => Math.sin(index));
    const row = personToInsert({ name: "Arjun", relation: "Friend", descriptor });
    const back = personFromRow({ ...personRow, descriptor: row.descriptor ?? null });
    expect(Array.from(back.descriptor!)).toEqual(Array.from(descriptor));
  });
});

describe("notes: row and app shape", () => {
  it("reads a row", () => {
    expect(noteFromRow(noteRow)).toEqual({
      id: noteRow.id,
      personId: personRow.id,
      title: "Coffee",
      body: "We met at the café.",
      occurredAt: new Date("2026-10-09T08:30:00Z"),
      createdAt: new Date("2026-10-09T08:31:00Z"),
      source: "dictation",
    });
  });

  it("treats an unknown source as an ordinary note", () => {
    expect(noteFromRow({ ...noteRow, source: "something-else" }).source).toBe("note");
  });

  it("builds an insert and an update; an update cannot move a note to another person", () => {
    const note = noteFromRow(noteRow);
    expect(noteToInsert(note)).toEqual({
      person_id: personRow.id,
      title: "Coffee",
      body: "We met at the café.",
      occurred_at: "2026-10-09T08:30:00.000Z",
      created_at: "2026-10-09T08:31:00.000Z",
      source: "dictation",
    });
    const update = noteToUpdate(note);
    expect(update).toEqual({
      title: "Coffee",
      body: "We met at the café.",
      occurred_at: "2026-10-09T08:30:00.000Z",
      source: "dictation",
    });
    expect(update).not.toHaveProperty("person_id");
  });
});
