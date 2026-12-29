import type { CaptionCue, EditPlan } from "@open-stream-clipper/contracts";
import { cueTokens } from "./captionTiming";

/** Rebase every source-relative timing field when the source clip is trimmed. */
export function trimTimeline(cues: CaptionCue[], plan: EditPlan | null, from: number, to: number) {
  const interval = <T extends { startSeconds: number; endSeconds: number }>(items: T[], begin = from, end = to): T[] =>
    items.filter(x => x.endSeconds > begin && x.startSeconds < end).map(x => ({ ...x,
      startSeconds: Number(Math.max(0, x.startSeconds - begin).toFixed(3)),
      endSeconds: Number((Math.min(end, x.endSeconds) - begin).toFixed(3)),
    }));
  const outputTime = (sourceTime: number) => {
    if (!plan?.keepSegments.length) return sourceTime;
    let elapsed = 0;
    for (const keep of plan.keepSegments) {
      const end = Math.min(sourceTime, keep.endSeconds);
      if (end <= keep.startSeconds) continue;
      const cuts = [...new Set([keep.startSeconds, end, ...plan.speedSegments.flatMap(s => [s.startSeconds, s.endSeconds]).filter(t => t > keep.startSeconds && t < end)])].sort((a, b) => a-b);
      for (let i = 1; i < cuts.length; i++) {
        const mid = (cuts[i-1] + cuts[i]) / 2;
        const rate = plan.speedSegments.find(s => s.startSeconds <= mid && mid <= s.endSeconds)?.rate || 1;
        elapsed += (cuts[i] - cuts[i-1]) / rate;
      }
    }
    return elapsed;
  };
  const outputFrom = outputTime(from), outputTo = outputTime(to);
  return {
    cues: interval(cues).map((c) => {
      if (!c.words) return c;
      const keptIndices: number[] = [];
      const words = c.words.flatMap((w, idx) => {
        if (w.endSeconds <= from || w.startSeconds >= to) return [];
        keptIndices.push(idx);
        return [{
          ...w,
          startSeconds: Number(Math.max(0, w.startSeconds - from).toFixed(3)),
          endSeconds: Number((Math.min(to, w.endSeconds) - from).toFixed(3)),
        }];
      });
      if (words.length > 0 && words.length < c.words.length && cueTokens(c.text).length === c.words.length) {
        const indexMap = new Map(keptIndices.map((oldIdx, newIdx) => [oldIdx, newIdx]));
        return {
          ...c,
          text: words.map((w) => w.word).join(" "),
          words,
          emphasisWords: c.emphasisWords?.flatMap((i) => (indexMap.has(i) ? [indexMap.get(i)!] : [])),
        };
      }
      return { ...c, words };
    }),
    plan: plan ? { ...plan, keepSegments: interval(plan.keepSegments), zoomEvents: interval(plan.zoomEvents, outputFrom, outputTo),
      speedSegments: interval(plan.speedSegments), sfxEvents: (plan.sfxEvents || []).filter(e => e.timeSeconds >= outputFrom && e.timeSeconds < outputTo).map(e => ({ ...e, timeSeconds: Number((e.timeSeconds - outputFrom).toFixed(3)) })),
    } : null,
  };
}
