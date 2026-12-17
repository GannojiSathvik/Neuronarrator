import { z } from "zod";
import { db, RELATION_OPTIONS, type FaceRecord } from "./faceDatabase";
import { validateMemory, type ConversationMemory } from "./memory";

type BackupPerson = Required<
  Pick<FaceRecord, "id" | "name" | "relation" | "isSample">
>;

const id = z.number().int().positive().safe();
const date = z.string().datetime().pipe(z.coerce.date());
const backupSchema = z
  .object({
    version: z.literal(1),
    exportedAt: date,
    people: z
      .array(
        z
          .object({
            id,
            name: z.string().trim().min(1).max(80),
            relation: z.enum([
              RELATION_OPTIONS[0],
              ...RELATION_OPTIONS.slice(1),
            ]),
            isSample: z.boolean(),
          })
          .strict(),
      )
      .min(1),
    memories: z.array(
      z
        .object({
          id,
          personId: id,
          title: z.string(),
          body: z.string(),
          occurredAt: date,
          createdAt: date,
          source: z.enum(["note", "sample", "dictation"]),
        })
        .strict(),
    ),
  })
  .strict();

export function exportLibrary(
  people: FaceRecord[],
  memories: ConversationMemory[],
) {
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date(),
      people: people.map(({ id, name, relation, isSample }) => ({
        id,
        name,
        relation,
        isSample: !!isSample,
      })),
      memories,
    },
    null,
    2,
  );
}

function parseBackup(text: string) {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Choose a valid NeuroNarrator JSON backup.");
  }
  const parsed = backupSchema.safeParse(data);
  if (!parsed.success)
    throw new Error(
      "Choose a version 1 NeuroNarrator backup with valid people and notes.",
    );
  // With strictNullChecks disabled, Zod infers required object keys as optional.
  const { people, memories } = parsed.data as {
    people: BackupPerson[];
    memories: Required<ConversationMemory>[];
  };
  const peopleIds = new Set(people.map((person) => person.id));
  const noteIds = new Set(memories.map((note) => note.id));
  if (peopleIds.size !== people.length || noteIds.size !== memories.length)
    throw new Error("The backup contains duplicate record IDs.");
  for (const note of memories) {
    if (!peopleIds.has(note.personId))
      throw new Error("A note refers to a missing person.");
    validateMemory(note);
  }
  return { people, memories, exportedAt: parsed.data.exportedAt.toISOString() };
}

function groupNotes(notes: ConversationMemory[]) {
  const groups = new Map<number, ConversationMemory[]>();
  for (const note of notes) {
    const group = groups.get(note.personId) ?? [];
    group.push(note);
    groups.set(note.personId, group);
  }
  return groups;
}

// Version 1 IDs belong to one browser. Compare whole profiles so namesakes
// never inherit one another's notes, even if their numeric IDs match.
function profileKey(
  person: Pick<FaceRecord, "name" | "relation" | "isSample">,
  notes: ConversationMemory[],
) {
  const entries = notes
    .map(({ title, body, occurredAt, createdAt, source }) =>
      JSON.stringify([title, body, occurredAt, createdAt, source]),
    )
    .sort();
  return JSON.stringify([
    person.name,
    person.relation,
    !!person.isSample,
    entries,
  ]);
}

async function planRestore(text: string) {
  const backup = parseBackup(text);
  const storedNotes = groupNotes(await db.memories.toArray());
  const existing = new Map<string, number>();
  const imported = new Set<string>();
  const storedPeople: (FaceRecord & { restoreSource?: string })[] =
    await db.faces.toArray();
  for (const person of storedPeople) {
    if (person.restoreSource?.startsWith(backup.exportedAt + "/")) {
      imported.add(person.restoreSource);
      continue;
    }
    const key = profileKey(person, storedNotes.get(person.id) ?? []);
    existing.set(key, (existing.get(key) ?? 0) + 1);
  }

  const notes = groupNotes(backup.memories);
  const additions: {
    restoreSource: string;
    person: BackupPerson;
    notes: ConversationMemory[];
  }[] = [];
  let noteCount = 0;
  for (const person of backup.people) {
    const restoreSource = backup.exportedAt + "/" + person.id;
    if (imported.has(restoreSource)) continue;
    const group = notes.get(person.id) ?? [];
    const key = profileKey(person, group);
    const matches = existing.get(key) ?? 0;
    if (matches) {
      existing.set(key, matches - 1);
      continue;
    }
    additions.push({ restoreSource, person, notes: group });
    noteCount += group.length;
  }
  return {
    additions,
    noteCount,
    skipped: backup.people.length - additions.length,
  };
}

export function previewBackup(text: string) {
  return db.transaction("r", db.faces, db.memories, () => planRestore(text));
}

export function restoreBackup(text: string) {
  return db.transaction("rw", db.faces, db.memories, async () => {
    const plan = await planRestore(text);
    const now = new Date();
    for (const { restoreSource, person, notes } of plan.additions) {
      const { name, relation, isSample } = person;
      const profile = {
        name,
        relation,
        isSample,
        restoreSource,
        createdAt: now,
        lastSeen: now,
      };
      const personId = await db.faces.add(profile);
      if (notes.length) {
        await db.memories.bulkAdd(
          notes.map(({ title, body, occurredAt, createdAt, source }) => ({
            personId,
            title,
            body,
            occurredAt,
            createdAt,
            source,
          })),
        );
      }
    }
    return plan.additions.length;
  });
}
