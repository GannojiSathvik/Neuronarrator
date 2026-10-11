// People and their saved faces, stored in the Postgres table public.people (Supabase).
// Reads come from the in-memory copy in libraryStore; writes go to Postgres first and are put in
// that copy only after the database has confirmed them.
import { supabase } from "@/integrations/supabase/client";
import { personFromRow, personToInsert, personToUpdate } from "./dbRows";
import { dbCall, libraryStore } from "./libraryStore";
import type { FaceRecord, RelationType } from "./faceRecord";

export { RELATION_OPTIONS, type FaceRecord, type RelationType } from "./faceRecord";

/** "Last seen" is written to the database at most this often per person. */
const LAST_SEEN_WRITE_INTERVAL_MS = 60_000;
const lastSeenWrittenAt = new Map<string, number>();

export const faceDB = {
  /** Add a new person with a face. Returns the new row's id. */
  async addFace(
    name: string,
    descriptor: Float32Array,
    relation: RelationType = "Acquaintance",
  ): Promise<string> {
    await libraryStore.ready();
    const now = new Date();
    const row = await dbCall(
      supabase
        .from("people")
        .insert(personToInsert({ name, relation, descriptor, lastSeen: now, createdAt: now }))
        .select()
        .single(),
    );
    libraryStore.putPeople([personFromRow(row)]);
    return row.id;
  },

  /** Save a face onto a person who already exists (never onto a sample person). */
  async enrollFace(personId: string, descriptor: Float32Array): Promise<string> {
    const { people } = await libraryStore.ready();
    const person = people.find((candidate) => candidate.id === personId);
    if (!person || person.isSample)
      throw new Error("Choose a real person from your memory space.");
    const changes = personToUpdate({ descriptor, lastSeen: new Date() });
    // is_sample is checked again by the database, in case this tab's copy is out of date
    const rows = await dbCall(
      supabase.from("people").update(changes).eq("id", personId).eq("is_sample", false).select(),
    );
    if (!rows?.length) throw new Error("Choose a real person from your memory space.");
    libraryStore.putPeople(rows.map(personFromRow));
    return personId;
  },

  /** The people in memory right now. Never touches the network: this is what face matching reads. */
  cachedFaces: (): FaceRecord[] => libraryStore.getSnapshot().people,

  /** Call `listener` whenever the people in memory change. Returns the function that stops it. */
  onChange: (listener: () => void): (() => void) => libraryStore.subscribe(listener),

  /** Every saved person, once the library has loaded. */
  async getAllFaces(): Promise<FaceRecord[]> {
    return (await libraryStore.ready()).people;
  },

  /** Delete a person. The database deletes their notes with them (on delete cascade). */
  async deleteFace(id: string): Promise<void> {
    await libraryStore.ready();
    await dbCall(supabase.from("people").delete().eq("id", id));
    lastSeenWrittenAt.delete(id);
    libraryStore.dropPeople([id]);
  },

  /**
   * Note that a person was just seen. The copy in memory changes at once; the database is
   * written at most once a minute per person. Called from the camera loop, which does not wait.
   */
  async updateLastSeen(id: string): Promise<void> {
    const now = new Date();
    libraryStore.patchPersonLocally(id, { lastSeen: now });
    const writtenAt = lastSeenWrittenAt.get(id);
    if (writtenAt !== undefined && now.getTime() - writtenAt < LAST_SEEN_WRITE_INTERVAL_MS) return;
    lastSeenWrittenAt.set(id, now.getTime());
    try {
      await dbCall(supabase.from("people").update(personToUpdate({ lastSeen: now })).eq("id", id));
    } catch (error) {
      // Let the next sighting try again instead of waiting out the interval
      lastSeenWrittenAt.delete(id);
      throw error;
    }
  },

  /** Forget every saved face (the 128 numbers) without deleting the people or their notes. */
  async clearAllFaces(): Promise<void> {
    const { userId, people } = await libraryStore.ready();
    await dbCall(
      supabase.from("people").update({ descriptor: null }).eq("user_id", userId).not("descriptor", "is", null),
    );
    libraryStore.putPeople(
      people.filter((person) => person.descriptor).map(({ descriptor: _forgotten, ...person }) => person),
    );
  },

  /** How many people have a face saved. */
  async getFaceCount(): Promise<number> {
    return (await libraryStore.ready()).people.filter((person) => !!person.descriptor).length;
  },
};
