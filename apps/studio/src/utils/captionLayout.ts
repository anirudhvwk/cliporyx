import type { CaptionOverlaySpec } from "@open-stream-clipper/contracts";

/**
 * Shared caption vertical position resolver mirroring osc_engine.captions.resolve_caption_vertical_pos.
 * Returns normalized vertical center Y in [0.06, 0.94].
 */
export function resolveCaptionVerticalPos(
  style: CaptionOverlaySpec,
  gameplayDstYNorm = 0,
  gameplayDstHNorm = 1,
): number {
  const anchor = style.regionAnchor ?? "canvas";
  const off = style.regionOffsetY ?? 0;
  if (anchor === "gameplay") {
    const base = gameplayDstYNorm + gameplayDstHNorm * 0.78;
    return Math.max(0.08, Math.min(0.92, Number((base + off).toFixed(4))));
  }
  if (anchor === "lower-matte") {
    const gpBottom = gameplayDstYNorm + gameplayDstHNorm;
    const base = gpBottom < 0.88 ? (gpBottom + 0.94) * 0.5 : 0.82;
    return Math.max(0.08, Math.min(0.92, Number((base + off).toFixed(4))));
  }
  if (anchor === "safe-area") {
    return Math.max(0.12, Math.min(0.84, Number((0.76 + off).toFixed(4))));
  }
  return Math.max(0.06, Math.min(0.94, Number((style.verticalPosNorm + off).toFixed(4))));
}

/**
 * Wrap tokens into lines matching Python _wrap_tokens_measured word/char limits and orphan balance.
 */
export function wrapCaptionTokens(
  tokens: string[],
  maxWordsPerLine: number,
  maxCharsPerCue: number,
): string[][] {
  if (tokens.length === 0) return [];
  const wordLimit = Math.max(1, maxWordsPerLine);
  const charLimit = Math.max(8, maxCharsPerCue);
  const lines: string[][] = [];
  let cur: string[] = [];
  let curChars = 0;

  for (const tok of tokens) {
    const candLen = cur.length + 1;
    const nextChars = curChars + tok.length + (cur.length > 0 ? 1 : 0);
    if (cur.length > 0 && (candLen > wordLimit || nextChars > charLimit)) {
      lines.push(cur);
      cur = [tok];
      curChars = tok.length;
    } else {
      cur.push(tok);
      curChars = nextChars;
    }
  }
  if (cur.length > 0) lines.push(cur);

  if (lines.length > 1 && lines[lines.length - 1].length === 1 && lines[lines.length - 2].length >= 3) {
    const prev = lines[lines.length - 2];
    const tail = [prev[prev.length - 1], ...lines[lines.length - 1]];
    if (tail.join(" ").length <= charLimit) {
      prev.pop();
      lines[lines.length - 1] = tail;
    }
  }
  return lines;
}

export function resolvePreviewFontFamily(fontName: string): string {
  const lower = fontName.toLowerCase();
  if (lower === "segoe ui black") return '"Segoe UI Black", "Segoe UI", Arial, sans-serif';
  if (lower === "arial black") return '"Arial Black", Arial, sans-serif';
  if (lower === "bahnschrift") return 'Bahnschrift, "Segoe UI", sans-serif';
  if (lower === "segoe ui") return '"Segoe UI", system-ui, sans-serif';
  if (lower === "impact") return 'Impact, "Arial Black", sans-serif';
  if (lower === "trebuchet ms") return '"Trebuchet MS", sans-serif';
  if (lower === "georgia") return 'Georgia, serif';
  return `${fontName}, Arial, sans-serif`;
}
