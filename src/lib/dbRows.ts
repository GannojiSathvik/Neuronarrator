// The one place where the app's shapes and the Postgres rows are converted into each other.
//   app:  camelCase fields, Date objects, a face descriptor as a Float32Array
//   row:  snake_case columns, ISO date strings, a face descriptor as a plain list of 128 numbers
// Nothing else in the app should read or build a row by hand.
import type { Database } from "@/integrations/supabase/types";
import { RELATION_OPTIONS, type FaceRecord, type RelationType } from "./faceRecord";
import { isValidDescriptor } from "./faceIdentity";
import { MEMORY_SOURCES, type ConversationMemory } from "./memory";

export type PersonRow = Database["public"]["Tables"]["people"]["Row"];
export type PersonInsert = Database["public"]["Tables"]["people"]["Insert"];
export type PersonUpdate = Database["public"]["Tables"]["people"]["Update"];
export type NoteRow = Database["public"]["Tables"]["notes"]["Row"];
export type NoteInsert = Database["public"]["Tables"]["notes"]["Insert"];
export type NoteUpdate = Database["public"]["Tables"]["notes"]["Update"];

/** A timestamp column as a Date. A missing or unreadable value becomes `fallback`. */
const toDate = (value: string | null | undefined, fallback: Date): Date => {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date;
};

/** The saved list of numbers as a Float32Array, or undefined when it is not 128 finite numbers. */
export function descriptorFromRow(value: number[] | null | undefined): Float32Array | undefined {
  if (!Array.isArray(value) || !isValidDescriptor(value)) return undefined;
  return new Float32Array(value);
}

/** A descriptor as the plain list Postgres stores. Throws rather than save a broken face. */
export function descriptorToRow(descriptor: ArrayLike<number>): number[] {
  if (!isValidDescriptor(descriptor)) throw new Error("Invalid face descriptor.");
  return Array.from(descriptor);
}

export function personFromRow(row: PersonRow): FaceRecord {
  const createdAt = toDate(row.created_at, new Date(0));
  const descriptor = descriptorFromRow(row.descriptor);
  return {
    id: row.id,
    name: row.name,
    relation: RELATION_OPTIONS.includes(row.relation as RelationType)
      ? (row.relation as RelationType)
      : "Acquaintance",
    // A person who has never been seen counts as last seen when they were added
    lastSeen: toDate(row.last_seen, createdAt),
    createdAt,
    ...(descriptor ? { descriptor } : {}),
    ...(row.is_sample ? { isSample: true } : {}),
  };
}

/** The columns for a new person. id and user_id are left for the database to fill in. */
export function personToInsert(
  person: Pick<FaceRecord, "name" | "relation"> & Partial<Pick<FaceRecord, "descriptor" | "lastSeen" | "createdAt" | "isSample">>,
): PersonInsert {
  return {
    name: person.name,
    relation: person.relation,
    descriptor: person.descriptor ? descriptorToRow(person.descriptor) : null,
    ...(person.lastSeen ? { last_seen: person.lastSeen.toISOString() } : {}),
    ...(person.createdAt ? { created_at: person.createdAt.toISOString() } : {}),
    is_sample: !!person.isSample,
  };
}

/** Only the columns that were asked to change. `descriptor: null` removes the saved face. */
export function personToUpdate(
  changes: Partial<Pick<FaceRecord, "name" | "relation" | "lastSeen" | "isSample">> & { descriptor?: ArrayLike<number> | null },
): PersonUpdate {
  const row: PersonUpdate = {};
  if (changes.name !== undefined) row.name = changes.name;
  if (changes.relation !== undefined) row.relation = changes.relation;
  if (changes.lastSeen !== undefined) row.last_seen = changes.lastSeen.toISOString();
  if (changes.isSample !== undefined) row.is_sample = changes.isSample;
  if (changes.descriptor !== undefined) row.descriptor = changes.descriptor === null ? null : descriptorToRow(changes.descriptor);
  return row;
}

export function noteFromRow(row: NoteRow): ConversationMemory {
  const createdAt = toDate(row.created_at, new Date(0));
  return {
    id: row.id,
    personId: row.person_id,
    title: row.title,
    body: row.body,
    occurredAt: toDate(row.occurred_at, createdAt),
    createdAt,
    source: MEMORY_SOURCES.includes(row.source as ConversationMemory["source"])
      ? (row.source as ConversationMemory["source"])
      : "note",
  };
}

/** The columns for a new note. id and user_id are left for the database to fill in. */
export function noteToInsert(
  note: Omit<ConversationMemory, "id" | "createdAt"> & { createdAt?: Date },
): NoteInsert {
  return {
    person_id: note.personId,
    title: note.title,
    body: note.body,
    occurred_at: note.occurredAt.toISOString(),
    ...(note.createdAt ? { created_at: note.createdAt.toISOString() } : {}),
    source: note.source,
  };
}

/** The columns an edit may change. A note never moves to another person. */
export function noteToUpdate(note: Omit<ConversationMemory, "id" | "createdAt" | "personId">): NoteUpdate {
  return {
    title: note.title,
    body: note.body,
    occurred_at: note.occurredAt.toISOString(),
    source: note.source,
  };
}
