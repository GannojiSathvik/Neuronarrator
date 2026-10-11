// People and notes for the Memory space and the camera page, stored in Postgres (Supabase).
//
// Reads (latest note, notes for a question) come from the in-memory copy in libraryStore, so the
// camera and describe loop never wait for the network. Writes go to Postgres first; the copy is
// updated only with rows the database has confirmed.
//
// Postgres does the work the IndexedDB transactions used to do: a person and their face are one
// row (one insert), and deleting a person deletes their notes through the foreign key's
// "on delete cascade". supabase-js has no multi-statement transaction, so the two operations that
// need several statements (sample story, removing samples) are written to be safe to repeat.
import { supabase } from "@/integrations/supabase/client";
import { noteFromRow, noteToInsert, noteToUpdate, personFromRow, personToInsert } from "./dbRows";
import { faceDB, RELATION_OPTIONS, type RelationType } from "./faceDatabase";
import { findMatchingPerson, isValidDescriptor } from "./faceIdentity";
import { DbError, dbCall, libraryStore } from "./libraryStore";
import {
  capPersonNotes,
  isTimelineMemory,
  MEMORY_SOURCES,
  selectPersonNotes,
  sightingNote,
  validateMemory,
  type ConversationMemory,
  type PersonNotes,
} from "./memory";

/** At most this many of a person's newest notes are ranked for a question. */
const NOTES_PER_PERSON_SCANNED = 50;

const PERSON_REMOVED = "This person was removed. Choose another person.";
const MEMORY_GONE = "This memory is no longer available.";

/** One person's notes from memory, newest first (the store keeps them in that order). */
const notesOf = (personId: string) =>
  libraryStore.getSnapshot().notes.filter((note) => note.personId === personId);

// Two "Explore a sample story" presses at once must create one sample, not two
let seeding: Promise<string> | null = null;

async function seedSampleStory(): Promise<string> {
  const { userId } = await libraryStore.ready();
  // Ask the database, not only this tab's copy: the sample may have been created elsewhere
  const existing = await dbCall(
    supabase.from("people").select("*").eq("user_id", userId).eq("is_sample", true).order("created_at", { ascending: true }),
  );
  if (existing?.length) {
    libraryStore.putPeople(existing.map(personFromRow));
    return (existing.find((person) => person.name === "Arjun Mehta") ?? existing[0]).id;
  }
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const sample = (name: string, relation: RelationType, lastSeenDaysAgo: number) =>
    personToInsert({ name, relation, isSample: true, createdAt: ago(14), lastSeen: ago(lastSeenDaysAgo) });
  // One insert for all three people: either all of them exist afterwards or none
  const people = await dbCall(
    supabase
      .from("people")
      .insert([sample("Arjun Mehta", "Friend", 2), sample("Meera Rao", "Family", 1), sample("Priya Shah", "Colleague", 4)])
      .select(),
  );
  const idOf = (name: string) => people.find((person) => person.name === name)!.id;
  const arjun = idOf("Arjun Mehta");
  const meera = idOf("Meera Rao");
  const priya = idOf("Priya Shah");
  try {
    const notes = await dbCall(
      supabase
        .from("notes")
        .insert(
          [
            {
              personId: arjun,
              title: "Coffee and weekend plans",
              body: "Arjun and I met for coffee at the café near the park. He is training for a half marathon. We planned a walk at the lakeside on Saturday morning and agreed to bring coffee.",
              occurredAt: ago(2),
              source: "sample" as const,
            },
            {
              personId: arjun,
              title: "The book he recommended",
              body: "Arjun recommended The Alchemist during our afternoon catch-up. He offered to bring his copy the next time we meet. I told him I would like to read it over the weekend.",
              occurredAt: ago(6),
              source: "sample" as const,
            },
            {
              personId: arjun,
              title: "A new running routine",
              body: "Arjun started running in the park before work. He said shorter, regular runs helped him build a routine. We talked about joining him for a walk sometime.",
              occurredAt: ago(10),
              source: "sample" as const,
            },
            {
              personId: meera,
              title: "Sunday family lunch",
              body: "Meera is coming over for lunch on Sunday. We decided to make vegetable pulao together. She will bring the ingredients and our old family photo album.",
              occurredAt: ago(1),
              source: "sample" as const,
            },
            {
              personId: priya,
              title: "Preparing our project demo",
              body: "Priya and I reviewed the project demo. We agreed to start with the user problem, show one complete journey, and then explain the architecture. She will help rehearse the presentation.",
              occurredAt: ago(4),
              source: "sample" as const,
            },
          ].map((note) => noteToInsert({ ...note, createdAt: now })),
        )
        .select(),
    );
    libraryStore.putPeople(people.map(personFromRow));
    libraryStore.putNotes(notes.map(noteFromRow));
    return arjun;
  } catch (error) {
    // No transaction spans the two inserts, so take the people back out rather than leave a
    // sample story with no notes. If this also fails, the next attempt finds and reuses them.
    await dbCall(supabase.from("people").delete().in("id", people.map((person) => person.id))).catch((cleanupError) =>
      console.error("[Memory] Could not undo a half-made sample story:", cleanupError),
    );
    throw error;
  }
}

export const memoryRepository = {
  /**
   * Add a person, optionally with the face descriptor from a photo taken in the Memory space.
   * The person and the face are one row written by one insert, so a rejected face never leaves
   * a faceless person behind.
   */
  async addPerson(
    name: string,
    relation: RelationType,
    descriptor?: Float32Array,
  ): Promise<string> {
    if (!name.trim() || name.trim().length > 80)
      throw new Error("Use a name between 1 and 80 characters.");
    if (!RELATION_OPTIONS.includes(relation))
      throw new Error("Choose a relationship.");
    if (descriptor && !isValidDescriptor(descriptor))
      throw new Error("Invalid face descriptor.");
    const { people } = await libraryStore.ready();
    if (descriptor) {
      const existing = findMatchingPerson(descriptor, people);
      if (existing)
        throw new Error(`This face is already saved as ${existing.name}.`);
    }
    const now = new Date();
    const row = await dbCall(
      supabase
        .from("people")
        .insert(personToInsert({ name: name.trim(), relation, descriptor, createdAt: now, lastSeen: now }))
        .select()
        .single(),
    );
    libraryStore.putPeople([personFromRow(row)]);
    return row.id;
  },

  async saveMemory(
    input: Omit<ConversationMemory, "id" | "createdAt">,
    id?: string,
  ): Promise<string> {
    validateMemory(input);
    if (!MEMORY_SOURCES.includes(input.source))
      throw new Error("Invalid note source.");
    const { people, notes } = await libraryStore.ready();
    if (!people.some((person) => person.id === input.personId))
      throw new Error(PERSON_REMOVED);
    const clean = {
      ...input,
      title: input.title.trim(),
      body: input.body.trim(),
    };
    if (id !== undefined) {
      const existing = notes.find((note) => note.id === id);
      if (!existing || existing.personId !== input.personId)
        throw new Error(MEMORY_GONE);
      // Matching on person_id as well means the database also refuses to move a note
      const rows = await dbCall(
        supabase.from("notes").update(noteToUpdate(clean)).eq("id", id).eq("person_id", input.personId).select(),
      );
      if (!rows?.length) throw new Error(MEMORY_GONE);
      libraryStore.putNotes(rows.map(noteFromRow));
      return id;
    }
    try {
      const row = await dbCall(
        supabase.from("notes").insert(noteToInsert({ ...clean, createdAt: new Date() })).select().single(),
      );
      libraryStore.putNotes([noteFromRow(row)]);
      return row.id;
    } catch (error) {
      // 23503: the person row is gone (foreign key). 42501: the person is not this user's.
      if (error instanceof DbError && (error.code === "23503" || error.code === "42501")) {
        void libraryStore.refreshQuietly();
        throw new Error(PERSON_REMOVED);
      }
      throw error;
    }
  },

  async deleteMemory(id: string): Promise<void> {
    await libraryStore.ready();
    await dbCall(supabase.from("notes").delete().eq("id", id));
    libraryStore.dropNotes([id]);
  },

  /** One person's most recent written note. An automatic sighting is never a "Last time" reminder. */
  latestMemory: async (personId: string): Promise<ConversationMemory | undefined> =>
    notesOf(personId).find(isTimelineMemory),

  /** Log that a known person was seen ("Seen at 4:12 PM on 10 Oct 2026."). */
  saveSighting(personId: string, at = new Date()): Promise<string> {
    return memoryRepository.saveMemory({ personId, ...sightingNote(at), occurredAt: at, source: "sighting" });
  },

  /**
   * Saved notes relevant to a spoken question, for each person (in order, up to 3): the top BM25
   * matches, or the newest notes when nothing matches, capped to PERSON_NOTES_MAX_CHARS in total.
   * Read from memory (no network), bounded to each person's newest NOTES_PER_PERSON_SCANNED notes.
   */
  async notesForQuestion(personIds: string[], question: string): Promise<PersonNotes[]> {
    const { people } = libraryStore.getSnapshot();
    const found = [...new Set(personIds)].slice(0, 3).map((personId) => {
      const person = people.find((candidate) => candidate.id === personId);
      if (!person) return null;
      const own = notesOf(personId);
      // Frequent sightings must not push written notes out of the scanned window
      const written = own.filter(isTimelineMemory).slice(0, NOTES_PER_PERSON_SCANNED);
      const sighting = own.find((memory) => !isTimelineMemory(memory));
      const memories = sighting ? [...written, sighting] : written;
      return { name: person.name, notes: selectPersonNotes(memories, personId, question) };
    });
    return capPersonNotes(found.filter((person): person is PersonNotes => !!person && person.notes.length > 0));
  },

  deletePerson: faceDB.deleteFace,

  /** Create the fictional sample story once. Returns the id of the person to open. */
  seedSampleStory(): Promise<string> {
    if (!seeding) {
      const run = seedSampleStory().finally(() => {
        if (seeding === run) seeding = null;
      });
      seeding = run;
    }
    return seeding;
  },

  /**
   * Remove the sample story but keep anything the user added to it. Three steps, each safe to
   * repeat if a later one fails: delete the seeded notes, delete sample people left with nothing
   * of the user's, and turn the rest into ordinary people.
   */
  async removeSamples(): Promise<void> {
    const before = await libraryStore.ready();
    const sampleIds = before.people.filter((person) => person.isSample).map((person) => person.id);
    if (!sampleIds.length) return;
    await dbCall(supabase.from("notes").delete().eq("source", "sample").in("person_id", sampleIds));
    // Read again so "has no notes left" is decided on what the database holds now
    await libraryStore.reload();
    const { people, notes } = libraryStore.getSnapshot();
    const samples = people.filter((person) => person.isSample);
    // Preserve user-written notes on sample profiles: only an untouched sample person is deleted
    const empty = samples.filter(
      (person) => !person.descriptor && !notes.some((note) => note.personId === person.id),
    );
    const kept = samples.filter((person) => !empty.includes(person));
    if (empty.length) {
      await dbCall(supabase.from("people").delete().in("id", empty.map((person) => person.id)));
      libraryStore.dropPeople(empty.map((person) => person.id));
    }
    if (kept.length) {
      const rows = await dbCall(
        supabase.from("people").update({ is_sample: false }).in("id", kept.map((person) => person.id)).select(),
      );
      libraryStore.putPeople((rows ?? []).map(personFromRow));
    }
  },
};
