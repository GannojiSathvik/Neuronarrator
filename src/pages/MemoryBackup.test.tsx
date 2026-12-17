import "fake-indexeddb/auto";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { db } from "@/lib/faceDatabase";
import { memoryRepository } from "@/lib/memoryRepository";
import MemoryWorkspace from "./MemoryWorkspace";

afterEach(async () => {
  cleanup();
  await db.delete();
});

it("previews a version 1 backup before adding any records", async () => {
  await db.open();
  await memoryRepository.seedSampleStory();
  const payload = JSON.stringify({
    version: 1,
    exportedAt: new Date(),
    people: await db.faces
      .toArray()
      .then((rows) =>
        rows.map(({ id, name, relation, isSample }) => ({
          id,
          name,
          relation,
          isSample,
        })),
      ),
    memories: await db.memories.toArray(),
  });
  await db.faces.clear();
  await db.memories.clear();
  render(
    <MemoryRouter>
      <MemoryWorkspace />
    </MemoryRouter>,
  );
  const input = await screen.findByLabelText("Choose a memory backup");
  fireEvent.change(input, {
    target: { files: [{ text: async () => payload }] },
  });
  expect(await screen.findByText(/3 people and 5 notes/)).toBeInTheDocument();
  expect(await db.faces.count()).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Restore backup" }));
  await waitFor(async () => expect(await db.memories.count()).toBe(5));
});
