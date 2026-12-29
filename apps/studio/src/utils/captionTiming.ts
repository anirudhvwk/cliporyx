import type { CaptionCue } from "@open-stream-clipper/contracts";

export const cueTokens = (text: string) => text.trim().split(/\s+/).filter(Boolean);

export function alignTimedWords(cue: CaptionCue) {
  const tokens = cueTokens(cue.text);
  const words = cue.words ?? [];
  let cursor = 0;
  return tokens.map((token) => {
    const word = words[cursor];
    if (word?.word !== token) return undefined;
    cursor++;
    return word;
  });
}

export function editCueText(cue: CaptionCue, text: string): CaptionCue {
  const before = cueTokens(cue.text);
  const after = cueTokens(text);
  const aligned = alignTimedWords(cue);
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const keep = (i: number) => i < prefix || i >= before.length - suffix;
  return {
    ...cue, text,
    words: aligned.filter((word, i): word is NonNullable<typeof word> => Boolean(word && keep(i))),
    emphasisWords: cue.emphasisWords?.filter(keep).map((i) => i < prefix ? i : i + after.length - before.length),
  };
}

export function rebaseCueTiming(cue: CaptionCue, nextStart: number, nextEnd: number): CaptionCue {
  const start = Number(Math.max(0, nextStart).toFixed(3));
  const end = Number(Math.max(start, nextEnd).toFixed(3));
  if (!cue.words?.length || end <= start) {
    return { ...cue, startSeconds: start, endSeconds: end };
  }
  const oldStart = cue.startSeconds;
  const oldSpan = cue.endSeconds - oldStart;
  const newSpan = end - start;
  let cursor = start;
  const words = cue.words.map((w, idx) => {
    const relS = oldSpan > 1e-4 ? Math.max(0, Math.min(1, (w.startSeconds - oldStart) / oldSpan)) : idx / cue.words!.length;
    const relE = oldSpan > 1e-4 ? Math.max(relS, Math.min(1, (w.endSeconds - oldStart) / oldSpan)) : (idx + 1) / cue.words!.length;
    const ws = Number(Math.max(cursor, Math.min(end - 0.001, start + relS * newSpan)).toFixed(3));
    const we = Number(Math.max(ws + 0.001, Math.min(end, start + relE * newSpan)).toFixed(3));
    cursor = we;
    return { ...w, startSeconds: ws, endSeconds: we };
  });
  return { ...cue, startSeconds: start, endSeconds: end, words };
}

export function validateCueTiming(cues: CaptionCue[], duration: number): string | null {
  const ordered = [...cues].sort((a, b) => a.startSeconds - b.startSeconds);
  for (const [index, cue] of ordered.entries()) {
    if (!cue.text.trim() || cue.startSeconds < 0 || !(cue.endSeconds > cue.startSeconds) || cue.endSeconds > duration + 0.001) {
      return `Caption ${index + 1} needs text and a valid interval inside the clip.`;
    }
    if (index && cue.startSeconds < ordered[index - 1].endSeconds - 0.001) {
      return `Captions ${index} and ${index + 1} overlap. Adjust their timing before rendering.`;
    }
    for (const [wi, word] of (cue.words ?? []).entries()) {
      if (word.startSeconds < cue.startSeconds - 0.001 || word.endSeconds > cue.endSeconds + 0.001 ||
        !(word.endSeconds > word.startSeconds) || (wi > 0 && word.startSeconds < cue.words![wi - 1].endSeconds - 0.001)) {
        return `Caption ${index + 1}, word ${wi + 1} has an invalid or overlapping interval.`;
      }
    }
  }
  return null;
}
