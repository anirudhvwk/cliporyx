import { expect, it } from "vitest";
import { trimTimeline } from "../src/utils/trimTimeline";

it("rebases word timestamps and removes cues outside the trimmed interval", () => {
  const result = trimTimeline([
    {
      startSeconds: 1,
      endSeconds: 4,
      text: "hello world",
      emphasisWords: [1],
      words: [
        { startSeconds: 1, endSeconds: 2, word: "hello" },
        { startSeconds: 3, endSeconds: 4, word: "world" },
      ],
    },
    { startSeconds: 6, endSeconds: 7, text: "outside" },
  ], null, 2, 5);
  expect(result.cues).toHaveLength(1);
  expect(result.cues[0].startSeconds).toBe(0);
  expect(result.cues[0].endSeconds).toBe(2);
  expect(result.cues[0].text).toBe("world");
  expect(result.cues[0].emphasisWords).toEqual([0]);
  expect(result.cues[0].words).toEqual([{ startSeconds: 1, endSeconds: 2, word: "world" }]);
});
