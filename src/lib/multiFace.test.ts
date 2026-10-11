import { describe, expect, it } from "vitest";
import {
  joinReminders,
  pickReminderPeople,
  toKnownFaces,
  unknownFaceCaption,
  unknownFacePrompt,
  facePosition,
} from "./multiFace";

const person = (id: string, name: string) => ({
  known: true,
  id,
  context: { name, relation: "Friend", daysSinceLastSeen: 1, isLongAbsence: false },
});

describe("toKnownFaces", () => {
  it("sends every recognised person and skips strangers", () => {
    const faces = toKnownFaces([person("1", "Asha"), { known: false }, person("2", "Ronit")]);
    expect(faces.map((face) => face.name)).toEqual(["Asha", "Ronit"]);
    expect(faces[0]).toEqual({ name: "Asha", relation: "Friend", daysSinceLastSeen: 1, isLongAbsence: false });
  });
});

describe("unknown-face wording", () => {
  it("keeps the single-stranger prompt", () => {
    expect(unknownFacePrompt(1)).toBe(
      "There's someone I don't know in front of you. To save them, say neuro remember and their name.",
    );
  });

  it("counts several strangers in words", () => {
    expect(unknownFacePrompt(2)).toMatch(/^There are two people I don't know/);
    expect(unknownFacePrompt(3)).toMatch(/three people/);
    expect(unknownFaceCaption(2)).toMatch(/^2 unknown faces/);
    expect(unknownFaceCaption(1)).toMatch(/^Unknown face detected/);
  });
});

describe("pickReminderPeople", () => {
  it("looks up at most two new people per cycle, most prominent first", () => {
    expect(pickReminderPeople(["5", "6", "7"], new Map())).toEqual({ lookup: ["5", "6"], refresh: [] });
  });

  it("only refreshes people already reminded this appearance", () => {
    const announced = new Map([["5", 1_000]]);
    expect(pickReminderPeople(["5", "6", "7"], announced)).toEqual({ lookup: ["6", "7"], refresh: ["5"] });
  });

  it("ignores a repeated id", () => {
    expect(pickReminderPeople(["5", "5"], new Map())).toEqual({ lookup: ["5"], refresh: [] });
  });
});

describe("joinReminders", () => {
  const reminders = [
    { name: "Asha", sentence: "Last time: coffee on Sunday." },
    { name: "Ronit", sentence: "" },
    { name: "Jake", sentence: "Last time: the hike." },
  ];

  it("says whose note it is when several people are in view", () => {
    expect(joinReminders(reminders, true)).toBe("Asha. Last time: coffee on Sunday. Jake. Last time: the hike.");
  });

  it("keeps the plain note for one person", () => {
    expect(joinReminders([reminders[0]], false)).toBe("Last time: coffee on Sunday.");
  });
});

describe("where each recognised person is", () => {
  const asha = { name: "Asha", relation: "Friend", daysSinceLastSeen: 0, isLongAbsence: false };

  it("names the third of the frame a face is in", () => {
    expect(facePosition({ x: 50, width: 200 }, 1280)).toBe("left");
    expect(facePosition({ x: 540, width: 200 }, 1280)).toBe("middle");
    expect(facePosition({ x: 1000, width: 200 }, 1280)).toBe("right");
  });

  it("sends the position with each known face when the frame width is known", () => {
    const faces = toKnownFaces([{ known: true, id: "1", context: asha, box: { x: 1000, width: 200 } }], 1280);
    expect(faces).toEqual([{ ...asha, position: "right" }]);
  });

  it("leaves the position out without a frame width", () => {
    expect(toKnownFaces([{ known: true, id: "1", context: asha, box: { x: 1000, width: 200 } }])).toEqual([asha]);
  });
});
