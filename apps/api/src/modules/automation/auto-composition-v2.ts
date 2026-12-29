import type { CreatorPreset, NormalizedRect } from "@open-stream-clipper/contracts";

// A crop must exclude the camera in BOTH foreground and blurred background.
export function safeCameraFreeCrop(camera: NormalizedRect, suggested?: NormalizedRect | null): NormalizedRect | null {
  const valid = (r: NormalizedRect) => [r.x,r.y,r.width,r.height].every(Number.isFinite) && r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 && r.x+r.width <= 1.000001 && r.y+r.height <= 1.000001;
  if (!valid(camera)) return null;
  const g = 0.012;
  const right = camera.x+camera.width+g, bottom = camera.y+camera.height+g;
  const candidates: NormalizedRect[] = [
    {x:right,y:0,width:1-right,height:1}, {x:0,y:0,width:camera.x-g,height:1},
    {x:0,y:bottom,width:1,height:1-bottom}, {x:0,y:0,width:1,height:camera.y-g},
  ];
  if (suggested) candidates.push(suggested);
  return candidates.filter(r => valid(r) && r.width*r.height >= 0.75 && (
    r.x >= right-1e-8 || r.x+r.width <= camera.x-g+1e-8 || r.y >= bottom-1e-8 || r.y+r.height <= camera.y-g+1e-8
  )).sort((a,b)=>b.width*b.height-a.width*a.height)[0] ?? null;
}

export function applyAutoCompositionV2(preset: CreatorPreset, confirmedCamera: boolean, suggested?: NormalizedRect | null): string {
  if (preset.outputAspectRatio !== "9:16" && preset.outputAspectRatio !== "1:1") return "Unsupported aspect: unchanged";
  const camera = preset.facecam.sourceBox;
  if (!confirmedCamera || !camera || !preset.facecam.enabled) return "Camera unconfirmed: unchanged";
  const crop = safeCameraFreeCrop(camera,suggested);
  if (!crop) {
    preset.facecam.enabled = false;
    preset.gameplay.sourceBox = null;
    preset.gameplay.eraseSourceWebcam = false;
    return "No safe camera-free crop: retained source camera; review required";
  }
  preset.gameplay.sourceBox = crop;
  preset.gameplay.fitMode = "blurred-gameplay";
  preset.gameplay.contentFit = "contain";
  preset.gameplay.eraseSourceWebcam = false;
  const square = preset.outputAspectRatio === "1:1";
  preset.facecam.aspectRatio = square ? "custom" : "source";
  preset.facecam.contentFit = "contain";
  preset.facecam.anchorToGameplay = false;
  preset.facecam.marginRightPx = null;
  preset.facecam.marginTopPx = null;
  preset.facecam.borderRadiusPx = 0;
  preset.facecam.targetBox = square ? {x:.335,y:.02,width:.33,height:.185} : {x:.56,y:.035,width:.40,height:.16};
  preset.gameplay.targetBox = square ? {x:0,y:.22,width:1,height:.5625} : {x:0,y:.22,width:1,height:.55};
  return "Disjoint camera crop proposed for foreground and background; HUD and rendered attribution require review";
}

export function cropPreservesHud(
  crop: NormalizedRect,
  protectedHuds: NormalizedRect[],
  minVisibleRatio = 0.9,
): boolean {
  for (const hud of protectedHuds) {
    const hudArea = hud.width * hud.height;
    if (hudArea <= 1e-6) continue;
    const ix = Math.max(0, Math.min(crop.x + crop.width, hud.x + hud.width) - Math.max(crop.x, hud.x));
    const iy = Math.max(0, Math.min(crop.y + crop.height, hud.y + hud.height) - Math.max(crop.y, hud.y));
    if ((ix * iy) / hudArea < minVisibleRatio) return false;
  }
  return true;
}
