import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fakeSupabase")).fake.client,
}));

import { fake } from "@/test/fakeSupabase";
import { AuthProvider } from "@/components/AuthProvider";
import { useMemoryLibrary } from "@/hooks/useMemoryLibrary";
import { libraryStore } from "@/lib/libraryStore";
import { memoryRepository } from "@/lib/memoryRepository";
import DatabaseViewer from "./DatabaseViewer";

const face = (value: number) => new Float32Array(128).fill(value);
const renderViewer = () =>
  render(
    <AuthProvider>
      <MemoryRouter>
        <DatabaseViewer />
      </MemoryRouter>
    </AuthProvider>,
  );
const table = (name: RegExp) => within(screen.getByRole("heading", { name }).closest("section")!);

beforeEach(async () => {
  await libraryStore.setUser(null);
  fake.reset();
  fake.signInAs("user-a");
  await libraryStore.setUser("user-a");
});

describe("the screens follow the library (what Dexie liveQuery used to do)", () => {
  it("useMemoryLibrary redraws after an add, an edit and a delete, and hides sightings", async () => {
    const { result } = renderHook(() => useMemoryLibrary());
    expect(result.current).toMatchObject({ people: [], memories: [], loading: false, error: "" });

    let person = "";
    await act(async () => {
      person = await memoryRepository.addPerson("Arjun", "Friend");
    });
    expect(result.current.people.map((candidate) => candidate.name)).toEqual(["Arjun"]);

    let note = "";
    await act(async () => {
      note = await memoryRepository.saveMemory({ personId: person, title: "Coffee", body: "First.", occurredAt: new Date("2020-01-01"), source: "note" });
      await memoryRepository.saveSighting(person, new Date("2021-01-01"));
    });
    expect(result.current.memories.map((memory) => memory.title)).toEqual(["Coffee"]);

    await act(async () => {
      await memoryRepository.saveMemory({ personId: person, title: "Coffee", body: "Edited.", occurredAt: new Date("2020-01-01"), source: "note" }, note);
    });
    expect(result.current.memories[0].body).toBe("Edited.");

    await act(async () => {
      await memoryRepository.deletePerson(person);
    });
    expect(result.current).toMatchObject({ people: [], memories: [] });
  });

  it("useMemoryLibrary reports a library that could not be opened", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await libraryStore.setUser(null);
    fake.failWith({ message: "TypeError: Failed to fetch" });
    const { result } = renderHook(() => useMemoryLibrary());
    await act(async () => {
      await libraryStore.setUser("user-a");
    });
    vi.restoreAllMocks();
    expect(result.current.error).toMatch(/Could not reach the database/);
    expect(result.current.loading).toBe(false);
  });
});

describe("/database", () => {
  it("says where the data is and how it is protected", async () => {
    renderViewer();
    expect(await screen.findByRole("heading", { name: "Database: Supabase Postgres" })).toBeTruthy();
    const page = document.body.textContent ?? "";
    expect(page).toMatch(/Postgres database hosted by Supabase/);
    expect(page).toMatch(/row level security/);
    expect(page).toMatch(/stored as 128 numbers.*never as a photo/);
    expect(page).toMatch(/read-only/);
    expect(page).not.toMatch(/IndexedDB|Dexie/);
  });

  it("shows the signed-in user's rows from both tables, with a face as a short preview only", async () => {
    const person = await memoryRepository.addPerson("Arjun", "Friend", face(0.25));
    await memoryRepository.saveMemory({ personId: person, title: "Coffee", body: "We met.", occurredAt: new Date("2020-01-01"), source: "note" });
    // Another user's row is in the database but must not appear
    fake.tables.people.push({ id: "other", user_id: "user-b", name: "Hidden", relation: "Friend", descriptor: null, last_seen: null, created_at: "2026-01-01T00:00:00+00:00", is_sample: false });
    renderViewer();
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^1 people · 1 notes/));
    const people = table(/public\.people/);
    expect(people.getByText("Arjun")).toBeTruthy();
    expect(people.getByText(person)).toBeTruthy();
    expect(people.getByText("user-a")).toBeTruthy();
    expect(people.getByText("128 numbers: 0.250, 0.250, 0.250, 0.250, …")).toBeTruthy();
    expect(screen.queryByText("Hidden")).toBeNull();
    const notes = table(/public\.notes/);
    expect(notes.getByText("Coffee")).toBeTruthy();
    expect(notes.getByText("→ Arjun")).toBeTruthy();
  });

  it("reads again after the app saves a change, and offers nothing that changes data", async () => {
    renderViewer();
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^0 people · 0 notes/));
    await act(async () => {
      await memoryRepository.addPerson("Meera", "Family");
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^1 people/));
    expect(screen.getByText("Meera")).toBeTruthy();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Sign out", "Read the database again"]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("explains a database that cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fake.failWith({ code: "PGRST205", message: "Could not find the table 'public.people' in the schema cache" });
    renderViewer();
    expect((await screen.findByRole("alert")).textContent).toMatch(/database tables are missing/);
    vi.restoreAllMocks();
  });
});
