import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { SignOutButton } from "@/components/SignOutButton";
import { useAuth } from "@/lib/authContext";
import type { NoteRow, PersonRow } from "@/lib/dbRows";
import { libraryStore, readTable } from "@/lib/libraryStore";

// Read-only view of what the app keeps for the signed-in user: the two Postgres tables (read
// straight from Supabase, shown with their real column names) and the localStorage settings.
// Nothing here can change or delete data.

const SETTING_PREFIX = "neuronarrator.";

const formatDate = (value: unknown) => {
  const date = value instanceof Date ? value : new Date(value as string);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
};

/** A descriptor is 128 numbers. Show how many there are and the first few, never the whole list. */
const describeDescriptor = (descriptor: unknown) => {
  const numbers = descriptor as ArrayLike<number> | undefined;
  if (!numbers || typeof numbers.length !== "number" || numbers.length === 0) return "No face saved";
  const preview = Array.from({ length: Math.min(4, numbers.length) }, (_, i) => Number(numbers[i]).toFixed(3));
  return `${numbers.length} numbers: ${preview.join(", ")}, …`;
};

const readSettings = () => {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(SETTING_PREFIX))
      .sort()
      .map((key) => ({ key, value: localStorage.getItem(key) ?? "" }));
  } catch {
    return [];
  }
};

const cell = "border-b border-slate-200 px-3 py-2 text-left align-top";
const head = `${cell} bg-slate-100 font-semibold text-slate-700`;

const DatabaseViewer = () => {
  const { session } = useAuth();
  const userId = session?.user.id;
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [settings] = useState(readSettings);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [problem, setProblem] = useState("");
  // Only the newest read may update the page
  const readNumberRef = useRef(0);

  const read = useCallback(async () => {
    if (!userId) return;
    const mine = ++readNumberRef.current;
    try {
      const [peopleRows, noteRows] = await Promise.all([
        readTable<PersonRow>("people", userId),
        readTable<NoteRow>("notes", userId),
      ]);
      if (mine !== readNumberRef.current) return;
      setPeople(peopleRows);
      setNotes(noteRows);
      setStatus("ready");
    } catch (error) {
      console.error("[Database] Could not read the tables:", error);
      if (mine !== readNumberRef.current) return;
      setProblem(error instanceof Error ? error.message : "Could not read the database.");
      setStatus("error");
    }
  }, [userId]);

  // Read on opening, and again whenever the app saves a change (the store tells us)
  useEffect(() => {
    void read();
    const unsubscribe = libraryStore.subscribe(() => void read());
    return () => {
      readNumberRef.current += 1;
      unsubscribe();
    };
  }, [read]);

  const nameOf = (personId: string) => people.find((person) => person.id === personId)?.name ?? "(deleted person)";

  return (
    <main className="min-h-screen bg-slate-50 p-6 text-slate-900 md:p-10">
      <div className="mx-auto flex max-w-6xl flex-col gap-8">
        <header className="flex flex-col gap-2">
          <Link to="/" className="text-sm font-medium text-blue-700 underline">
            ← Back to Memory space
          </Link>
          <h1 className="text-3xl font-bold">Database: Supabase Postgres</h1>
          <p className="max-w-3xl text-slate-600">
            These are the rows of two tables in a Postgres database hosted by Supabase, read over the network for the
            account that is signed in. Every row carries the user_id of its owner, and row level security makes the
            database itself refuse to return or change anyone else’s rows. This page is read-only.
          </p>
          <SignOutButton className="text-slate-700" />
          <p role="status" className="text-sm text-slate-600">
            {status === "loading" && "Reading the database…"}
            {status === "ready" && `${people.length} people · ${notes.length} notes · read again after every change the app saves`}
          </p>
          {status === "error" && (
            <p role="alert" className="text-sm font-medium text-red-800">
              {problem}
            </p>
          )}
          <div>
            <button
              type="button"
              onClick={() => void read()}
              className="rounded-md border border-slate-400 bg-white px-3 py-1 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              Read the database again
            </button>
          </div>
        </header>

        <section aria-labelledby="faces-heading" className="flex flex-col gap-3">
          <h2 id="faces-heading" className="text-xl font-semibold">
            Table 1: public.people <span className="font-normal text-slate-500">(one row per person)</span>
          </h2>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] border-collapse text-sm">
              <thead>
                <tr>
                  <th scope="col" className={head}>id</th>
                  <th scope="col" className={head}>user_id</th>
                  <th scope="col" className={head}>name</th>
                  <th scope="col" className={head}>relation</th>
                  <th scope="col" className={head}>descriptor (face)</th>
                  <th scope="col" className={head}>last_seen</th>
                  <th scope="col" className={head}>created_at</th>
                  <th scope="col" className={head}>is_sample</th>
                </tr>
              </thead>
              <tbody>
                {people.map((person) => (
                  <tr key={person.id}>
                    <td className={`${cell} font-mono text-xs`}>{person.id}</td>
                    <td className={`${cell} font-mono text-xs`}>{person.user_id}</td>
                    <td className={cell}>{person.name}</td>
                    <td className={cell}>{person.relation}</td>
                    <td className={`${cell} font-mono text-xs`}>{describeDescriptor(person.descriptor)}</td>
                    <td className={cell}>{formatDate(person.last_seen)}</td>
                    <td className={cell}>{formatDate(person.created_at)}</td>
                    <td className={cell}>{person.is_sample ? "true" : "—"}</td>
                  </tr>
                ))}
                {status === "ready" && people.length === 0 && (
                  <tr>
                    <td className={cell} colSpan={8}>
                      No people saved yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-slate-600">
            A face is stored as 128 numbers made by face-api.js in this browser, never as a photo; only the first four
            are shown here. id is a uuid the database makes. user_id is the signed-in account that owns the row.
          </p>
        </section>

        <section aria-labelledby="memories-heading" className="flex flex-col gap-3">
          <h2 id="memories-heading" className="text-xl font-semibold">
            Table 2: public.notes <span className="font-normal text-slate-500">(one row per note)</span>
          </h2>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] border-collapse text-sm">
              <thead>
                <tr>
                  <th scope="col" className={head}>id</th>
                  <th scope="col" className={head}>person_id</th>
                  <th scope="col" className={head}>title</th>
                  <th scope="col" className={head}>body</th>
                  <th scope="col" className={head}>occurred_at</th>
                  <th scope="col" className={head}>created_at</th>
                  <th scope="col" className={head}>source</th>
                </tr>
              </thead>
              <tbody>
                {notes.map((note) => (
                  <tr key={note.id}>
                    <td className={`${cell} font-mono text-xs`}>{note.id}</td>
                    <td className={cell}>
                      <span className="font-mono text-xs">{note.person_id}</span>{" "}
                      <span className="text-slate-500">→ {nameOf(note.person_id)}</span>
                    </td>
                    <td className={cell}>{note.title}</td>
                    <td className={`${cell} max-w-md whitespace-pre-wrap break-words`}>{note.body}</td>
                    <td className={cell}>{formatDate(note.occurred_at)}</td>
                    <td className={cell}>{formatDate(note.created_at)}</td>
                    <td className={cell}>{note.source}</td>
                  </tr>
                ))}
                {status === "ready" && notes.length === 0 && (
                  <tr>
                    <td className={cell} colSpan={7}>
                      No notes saved yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-slate-600">
            person_id links each note to a row in public.people; deleting a person deletes their notes. Every note
            also has a user_id column (not shown) used by row level security. Notes with source “sighting” are written
            automatically when a saved face is recognised.
          </p>
        </section>

        <section aria-labelledby="settings-heading" className="flex flex-col gap-3">
          <h2 id="settings-heading" className="text-xl font-semibold">
            Settings <span className="font-normal text-slate-500">(localStorage in this browser, not the database)</span>
          </h2>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr>
                  <th scope="col" className={head}>key</th>
                  <th scope="col" className={head}>value</th>
                </tr>
              </thead>
              <tbody>
                {settings.map((setting) => (
                  <tr key={setting.key}>
                    <td className={`${cell} font-mono text-xs`}>{setting.key}</td>
                    <td className={cell}>{setting.value}</td>
                  </tr>
                ))}
                {settings.length === 0 && (
                  <tr>
                    <td className={cell} colSpan={2}>
                      No settings saved yet; the app is using its defaults.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
};

export default DatabaseViewer;
