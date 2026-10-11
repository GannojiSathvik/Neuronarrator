import { describe, expect, it } from "vitest";
import {
  assignIdentities,
  euclideanDistance,
  findMatchingPerson,
  isValidDescriptor,
  MATCH_THRESHOLD,
  toFloat32Array,
  isEnrolmentQuality,
} from "./faceIdentity";

// 2-number "descriptors" keep the geometry readable; the maths is the same for 128.
describe("euclideanDistance", () => {
  it("is the straight-line distance", () => {
    expect(euclideanDistance([0, 0], [3, 4])).toBe(5);
  });

  it("is infinite for descriptors of different lengths", () => {
    expect(euclideanDistance([0], [0, 0])).toBe(Infinity);
  });
});

describe("assignIdentities", () => {
  const ronit = [0, 0];
  const asha = [1, 0];

  it("matches each face to its own person", () => {
    const result = assignIdentities([[1, 0.1], [0, 0.1]], [ronit, asha]);
    expect(result.map((r) => r.person)).toEqual([1, 0]);
  });

  it("never gives one person to two faces: the closer face wins, the other is unknown", () => {
    // Both faces look like Ronit; the second is closer
    const result = assignIdentities([[0, 0.3], [0, 0.1]], [ronit]);
    expect(result[1]).toEqual({ person: 0, distance: expect.closeTo(0.1) });
    expect(result[0].person).toBeNull();
    // An unknown still reports its nearest distance, for the logs
    expect(result[0].distance).toBeCloseTo(0.3);
  });

  it("assigns the closest pair first, so a slightly worse face falls to its second choice", () => {
    // Face 0 is 0.2 from Ronit and 0.4 from Asha; face 1 is 0.1 from Ronit. Face 1 takes Ronit,
    // face 0 gets Asha rather than nobody.
    const near = [0, 0];
    const far = [0.6, 0];
    const result = assignIdentities([[0.2, 0], [-0.1, 0]], [near, far]);
    expect(result.map((r) => r.person)).toEqual([1, 0]);
  });

  it("leaves a face unknown when nobody is under the threshold", () => {
    const result = assignIdentities([[5, 5]], [ronit, asha]);
    expect(result[0].person).toBeNull();
    expect(assignIdentities([[0, MATCH_THRESHOLD]], [ronit])[0].person).toBeNull();
  });

  it("handles no saved people and no faces", () => {
    expect(assignIdentities([[0, 0]], [])).toEqual([{ person: null, distance: Infinity }]);
    expect(assignIdentities([], [ronit])).toEqual([]);
  });
});

describe("isValidDescriptor", () => {
  it("accepts exactly 128 finite numbers", () => {
    expect(isValidDescriptor(new Float32Array(128).fill(0.1))).toBe(true);
  });

  it("rejects the wrong length and non-finite values", () => {
    expect(isValidDescriptor(new Float32Array(64))).toBe(false);
    const broken = new Float32Array(128);
    broken[0] = Number.POSITIVE_INFINITY;
    expect(isValidDescriptor(broken)).toBe(false);
  });
});

describe("findMatchingPerson", () => {
  const face = (value: number) => new Float32Array(128).fill(value);
  const arjun = { name: "Arjun", descriptor: face(0.1) };
  const meera = { name: "Meera", descriptor: face(0.3) };

  it("returns the closest saved person inside the threshold", () => {
    expect(findMatchingPerson(face(0.11), [meera, arjun])).toBe(arjun);
  });

  it("returns null for a face nobody matches", () => {
    expect(findMatchingPerson(face(0.2), [arjun, meera])).toBeNull();
  });

  it("skips people without a face, sample people and unreadable descriptors", () => {
    const people = [
      { name: "No face" },
      { name: "Sample", descriptor: face(0.1), isSample: true },
      { name: "Broken", descriptor: "not a descriptor" },
    ];
    expect(findMatchingPerson(face(0.1), people)).toBeNull();
  });

  it("reads a descriptor that IndexedDB returned as a plain array", () => {
    const stored = { name: "Arjun", descriptor: Array.from(face(0.1)) };
    expect(toFloat32Array(stored.descriptor)).toBeInstanceOf(Float32Array);
    expect(findMatchingPerson(face(0.1), [stored])).toBe(stored);
  });
});

describe("assignIdentities: prefer unknown over a wrong name", () => {
  const at = (offset: number) => {
    const values = new Float32Array(128);
    values[0] = offset;
    return values;
  };

  it("leaves a face unknown when two saved people are about equally near", () => {
    // 0.45 from one person and 0.48 from the other: no clear winner
    const [result] = assignIdentities([at(0)], [at(0.45), at(-0.48)]);
    expect(result).toMatchObject({ person: null, ambiguous: true });
  });

  it("still names a clearly close face even with another person nearby", () => {
    const [result] = assignIdentities([at(0)], [at(0.3), at(-0.33)]);
    expect(result.person).toBe(0);
  });

  it("names a face that beats the runner-up by a clear gap", () => {
    const [result] = assignIdentities([at(0)], [at(0.45), at(-0.54)]);
    expect(result.person).toBe(0);
  });

  it("does not count a person already given to a closer face as the runner-up", () => {
    // Face 1 is clearly person 1. Face 0 is 0.45 from person 0 and 0.47 from person 1, but
    // person 1 is taken, so face 0 is person 0 without doubt.
    const results = assignIdentities([at(0), at(0.5)], [at(0.45), at(0.47)]);
    expect(results.map((result) => result.person)).toEqual([0, 1]);
  });

  it("does not hand an ambiguous face to the runner-up afterwards", () => {
    const results = assignIdentities([at(0)], [at(0.45), at(-0.46)]);
    expect(results[0].person).toBeNull();
  });
});

describe("isEnrolmentQuality", () => {
  it("accepts a clear, large face", () => {
    expect(isEnrolmentQuality(0.9, { width: 200, height: 210 })).toBe(true);
  });

  it("rejects a small face", () => {
    expect(isEnrolmentQuality(0.9, { width: 60, height: 70 })).toBe(false);
  });

  it("rejects an uncertain detection", () => {
    expect(isEnrolmentQuality(0.4, { width: 200, height: 200 })).toBe(false);
  });
});
