import type { CaptionOverlaySpec } from "@open-stream-clipper/contracts";

import { CAPTION_PRESET_LIBRARY } from "@open-stream-clipper/contracts";
export { CAPTION_PRESET_LIBRARY, type CaptionPresetItem } from "@open-stream-clipper/contracts";

export function applyCaptionPresetPatch(
  current: CaptionOverlaySpec,
  presetOrStyleId: string,
): CaptionOverlaySpec {
  const item = CAPTION_PRESET_LIBRARY.find((p) => p.id === presetOrStyleId);
  if (!item) {
    return { ...current, animationStyle: presetOrStyleId as CaptionOverlaySpec["animationStyle"] };
  }
  return {
    ...current,
    ...item.patch,
    box: item.patch.box ? { ...(current.box ?? {}), ...item.patch.box } : current.box,
    gradient: item.patch.gradient ? { ...(current.gradient ?? {}), ...item.patch.gradient } : current.gradient,
    shadow: item.patch.shadow ? { ...(current.shadow ?? {}), ...item.patch.shadow } : current.shadow,
    glow: item.patch.glow ? { ...(current.glow ?? {}), ...item.patch.glow } : current.glow,
    underline: item.patch.underline ? { ...(current.underline ?? {}), ...item.patch.underline } : current.underline,
  };
}
