import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// face-api.js pulls in TensorFlow, so the model module is replaced: the test decides what the
// "photo" contains.
const models = vi.hoisted(() => ({
  loadFaceModels: vi.fn().mockResolvedValue(undefined),
  describeSingleFace: vi.fn(),
}));
vi.mock("@/lib/faceModels", () => models);

// People are saved through an in-memory fake of the supabase client (src/test/fakeSupabase.ts)
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fakeSupabase")).fake.client,
}));

import { fake } from "@/test/fakeSupabase";
import { libraryStore } from "@/lib/libraryStore";
import { memoryRepository } from "@/lib/memoryRepository";
import { PersonEditor } from "./MemoryEditors";

const face = (value: number) => new Float32Array(128).fill(value);
const stop = vi.fn();
const getUserMedia = vi.fn();

const openEditor = () => {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  render(<PersonEditor onSaved={onSaved} onClose={onClose} />);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Arjun" } });
  return { onSaved, onClose };
};

/** Turn the camera on and make jsdom's <video> look like it has a frame. */
const startCamera = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Turn on camera" }));
  const video = await screen.findByLabelText("Camera preview for this person's face");
  Object.defineProperty(video, "readyState", { value: 2 });
  Object.defineProperty(video, "videoWidth", { value: 640 });
};

beforeEach(async () => {
  await libraryStore.setUser(null);
  fake.reset();
  fake.signInAs("user-a");
  await libraryStore.setUser("user-a");
  stop.mockClear();
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop }] });
  models.describeSingleFace.mockReset();
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});

describe("PersonEditor face photo", () => {
  it("does not touch the camera until asked, and still saves without a photo", async () => {
    const { onSaved } = openEditor();
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Add person" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(fake.tables.people[0].descriptor).toBeNull();
  });

  it("saves the captured face with the person and turns the camera off", async () => {
    models.describeSingleFace.mockResolvedValue({ status: "ok", descriptor: face(0.1) });
    const { onSaved } = openEditor();
    await startCamera();
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    await screen.findByText(/Face captured\. It will be saved/);
    expect(stop).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Add person with face" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [person] = fake.tables.people;
    expect(person.name).toBe("Arjun");
    expect(person.descriptor).toEqual(Array.from(face(0.1)));
    expect(onSaved).toHaveBeenCalledWith(person.id);
  });

  it("explains a denied camera permission", async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Turn on camera" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/permission was denied/);
  });

  it.each([
    [{ status: "none" }, /No face was found/],
    [{ status: "many", count: 2 }, /More than one face/],
  ])("keeps the camera on and explains %o", async (result, message) => {
    models.describeSingleFace.mockResolvedValue(result);
    openEditor();
    await startCamera();
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(message);
    expect(screen.getByRole("button", { name: "Take photo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add person" })).toBeTruthy();
  });

  it("reports that face recognition could not load", async () => {
    models.loadFaceModels.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
    openEditor();
    await startCamera();
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not load/);
  });

  it("does not keep a face that already belongs to someone saved", async () => {
    await memoryRepository.addPerson("Meera", "Family", face(0.1));
    models.describeSingleFace.mockResolvedValue({ status: "ok", descriptor: face(0.11) });
    openEditor();
    await startCamera();
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/already saved as Meera/);
    expect(screen.getByRole("button", { name: "Add person" })).toBeTruthy();
  });

  it("stops the camera when the dialog is cancelled", async () => {
    const { onClose } = openEditor();
    await startCamera();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(stop).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps the dialog open and says why when the database cannot save the person", async () => {
    const { onSaved, onClose } = openEditor();
    fake.failWith({ message: "TypeError: Failed to fetch" });
    fireEvent.click(screen.getByRole("button", { name: "Add person" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not reach the database/);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(fake.tables.people).toHaveLength(0);
  });
});
