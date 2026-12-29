import type { CreatorPreset, NormalizedRect } from "@open-stream-clipper/contracts";

const full = {x:0,y:0,width:1,height:1};
function intersection(a:NormalizedRect,b:NormalizedRect):number {
  return Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)) *
    Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
}
export function preserves(box:NormalizedRect, regions:NormalizedRect[]):boolean {
  return regions.every(r=>r.width>0 && r.height>0 && intersection(box,r)/(r.width*r.height)>=.90);
}
export function chooseOwnerFrame(width:number,height:number,aspect:number,regions:NormalizedRect[],retainedCamera?:NormalizedRect|null) {
  if (!(width>0 && height>0 && aspect>0)) return null;
  // A 75–80% horizontal source window expands sharp panel height by 1.25–1.33x.
  // Do not stretch. Keep a known embedded camera entirely visible.
  for (const fraction of [.75,.80,.90,1]) {
    if (fraction<1 && !regions.length) continue;
    const h=aspect*height/(width*fraction);
    if (h>.72 && fraction<1) continue;
    for (const x of [(1-fraction)/2,0,1-fraction]) {
      const crop={x,y:0,width:fraction,height:1};
      if(!preserves(crop,regions)) continue;
      if(retainedCamera && intersection(crop,retainedCamera)<retainedCamera.width*retainedCamera.height-1e-8) continue;
      return {crop, fraction, panelHeight:Math.min(.72,h)};
    }
  }
  return {crop:full,fraction:1,panelHeight:Math.min(.72,aspect*height/width)};
}
export function applyOwnerFrame(preset:CreatorPreset,width:number,height:number,huds:NormalizedRect[],retainedCamera?:NormalizedRect|null, uncertainCamera=false):string {
  preset.gameplay.fitMode="blurred-gameplay";
  // Extracted-camera compositions already occupy an independently positioned panel.
  // Do not introduce a second crop; the 11A HUD guard has precedence.
  if(preset.facecam.enabled && preset.facecam.sourceBox) return "R1: independent camera composition preserved; blurred fill enabled";
  const aspect=preset.outputResolution.width/preset.outputResolution.height;
  const proposal=chooseOwnerFrame(width,height,aspect,uncertainCamera?[]:huds,retainedCamera);
  if(!proposal) return "NEEDS_REVIEW: source dimensions unavailable; blurred fill only";
  preset.gameplay.sourceBox=proposal.fraction<1?proposal.crop:null;
  preset.gameplay.contentFit="contain";
  preset.gameplay.zoom=1;
  preset.gameplay.focusX=.5;
  preset.gameplay.focusY=.5;
  const h=proposal.panelHeight;
  preset.gameplay.targetBox={x:0,y:(1-h)/2,width:1,height:h};
  return proposal.fraction<1 ? `R1: ${Math.round(proposal.fraction*100)}% visible source width; larger sharp panel; HUD and camera checked, playback review required`
    : "NEEDS_REVIEW: 75–80% crop not proven safe; full context with blurred fill";
}
