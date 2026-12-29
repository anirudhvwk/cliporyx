import { describe, expect, it } from "vitest";
import { alignTimedWords, editCueText, rebaseCueTiming, validateCueTiming } from "../src/utils/captionTiming";

const cue = {
  startSeconds: 0, endSeconds: 2, text: "one two three", emphasisWords: [1, 2],
  words: [
    { word: "one", startSeconds: 0.2, endSeconds: 0.4 },
    { word: "two", startSeconds: 0.6, endSeconds: 0.8 },
    { word: "three", startSeconds: 1, endSeconds: 1.4 },
  ],
};

describe("caption timing edits", () => {
  it("keeps unchanged edge timestamps and marks replaced text untimed", () => {
    const changed = editCueText(cue, "one brand new three");
    expect(alignTimedWords(changed)).toEqual([cue.words[0], undefined, undefined, cue.words[2]]);
    expect(changed.emphasisWords).toEqual([3]);
  });

  it("rejects overlaps, stale cue bounds and word overlap before saving", () => {
    expect(validateCueTiming([cue], 2)).toBeNull();
    expect(validateCueTiming([cue, { ...cue, startSeconds: 1, endSeconds: 3 }], 3)).toMatch(/overlap/);
    expect(validateCueTiming([{ ...cue, endSeconds: 1.1 }], 2)).toMatch(/invalid/);
    expect(validateCueTiming([cue], 1)).toMatch(/inside the clip/);
  });

  it("rebases word timestamps proportionally when cue boundaries are resized", () => {
    const resized = rebaseCueTiming(cue, 0.5, 1.5);
    expect(validateCueTiming([resized], 2)).toBeNull();
    expect(resized.words?.[0].startSeconds).toBeGreaterThanOrEqual(0.5);
    expect(resized.words?.[2].endSeconds).toBeLessThanOrEqual(1.5);
  });
});
