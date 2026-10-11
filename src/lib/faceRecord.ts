// The shape of one saved person inside the app (the Postgres row is converted in dbRows.ts).

export type RelationType =
  "Family" | "Friend" | "Doctor" | "Colleague" | "Stranger" | "Acquaintance";

export const RELATION_OPTIONS: RelationType[] = [
  "Family",
  "Friend",
  "Doctor",
  "Colleague",
  "Stranger",
  "Acquaintance",
];

export interface FaceRecord {
  /** The row's uuid in public.people. */
  id: string;
  name: string;
  relation: RelationType;
  lastSeen: Date;
  /** 128 numbers from face-api.js. Absent for a person with no face saved. */
  descriptor?: Float32Array;
  createdAt: Date;
  isSample?: boolean;
}
