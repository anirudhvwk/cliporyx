import type { CreatorPreset, FacecamDetectionResult, NormalizedRect } from "@open-stream-clipper/contracts";

const rect=(x:number,y:number,width:number,height:number):NormalizedRect=>({x,y,width,height});
const area=(a:NormalizedRect,b:NormalizedRect)=>Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
const coverage=(a:NormalizedRect,b:NormalizedRect)=>area(a,b)/Math.max(1e-8,b.width*b.height);
const valid=(r:NormalizedRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.x>=0&&r.y>=0&&r.width>0&&r.height>0&&r.x+r.width<=1.00001&&r.y+r.height<=1.00001;

export function referenceGeometry(width:number,height:number,huds:NormalizedRect[],camera?:NormalizedRect|null,stable=false) {
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0) return null;
  const aspect=9/16, desiredHeight=.53;
  // The marked layout is ~53% of the canvas high, not 75% source width.
  // Full-height source crop with exact aspect: 16:9 -> ~60% visible horizontal width.
  const target=Math.min(1,aspect*height/(width*desiredHeight));
  const regions=huds.filter(valid);
  const core=rect(.30,0,.40,1);
  if(camera&&!valid(camera)) return null;
  const options:{crop:NormalizedRect,panelHeight:number,sideLoss:number,score:number,separate:boolean}[]=[];
  const paddedCam=camera?rect(Math.max(0,camera.x-.006),0,Math.min(1,camera.x+camera.width+.006)-Math.max(0,camera.x-.006),1):null;
  for(const f of [...new Set([target,Math.min(1,target+.05),Math.min(1,target+.10),.75,.80,.90,1])].filter(f=>f>=target-1e-6)) {
    const h=aspect*height/(width*f);
    if(h>.55) continue;
    const maxX=1-f;
    for(const x of [...new Set([maxX/2,0,maxX,...Array.from({length:21},(_,i)=>maxX*i/20)])]) {
      const crop=rect(x,0,f,1);
      if(coverage(crop,core)<.999)continue;
      // A central HUD is essential. Peripheral HUD loss is disclosed, not a QC pass.
      const central=regions.filter(r=>r.x+r.width/2>=.30&&r.x+r.width/2<=.70);
      if(central.some(r=>coverage(crop,r)<.90))continue;
      const separate=!!(stable&&camera&&paddedCam&&area(crop,paddedCam)<1e-8);
      if(camera&&!separate&&coverage(crop,camera)<.999)continue;
      const sideLoss=regions.filter(r=>coverage(crop,r)<.90).length;
      const score=Math.abs(desiredHeight-h)*10+Math.abs(x+f/2-.5)*1.3+sideLoss*.10+(stable&&camera&&!separate?3:0);
      options.push({crop,panelHeight:h,sideLoss,score,separate});
    }
  }
  return options.sort((a,b)=>a.score-b.score)[0]??null;
}

export function applyReferenceLayout(preset:CreatorPreset,width:number,height:number,huds:NormalizedRect[],detection?:FacecamDetectionResult|null,allowSeparate=true):string {
  if(preset.outputAspectRatio!=="9:16")return "R2: owner-approved square composition preserved";
  const cam=detection?.sourceBox??null;
  // A changing or full-frame camera is deliberately not copied into an overlay.
  const stable=Boolean(allowSeparate&&cam&&detection?.status==="detected"&&detection.confidence>=.80&&detection.sampleCount>=3&&detection.clusterFramesMatched/detection.sampleCount>=.70&&cam.width<=.32&&cam.height<=.45);
  const p=referenceGeometry(width,height,huds,cam,stable);
  if(!p)return "NEEDS_REVIEW: no reference crop retains central gameplay and known camera";
  const g=preset.gameplay;
  g.fitMode="blurred-gameplay"; g.contentFit="contain"; g.zoom=1; g.focusX=.5; g.focusY=.5;
  g.eraseSourceWebcam=false; g.opacity=1; g.blurSigma=Math.max(16,g.blurSigma);
  g.sourceBox=p.crop.width<.99999?p.crop:null;
  const h=p.panelHeight;
  const y=p.separate ? .27 : Math.max(.12,(.88-h)/2);
  g.targetBox=rect(0,y,1,h);
  const fc=preset.facecam;
  fc.enabled=p.separate;
  if(p.separate&&cam) {
    fc.sourceBox=cam; fc.anchorToGameplay=false; fc.aspectRatio="custom"; fc.contentFit="contain";
    const aspect=width*cam.width/(height*cam.height);
    const w=Math.min(.78,.21*aspect/(9/16));
    const ch=w*(9/16)/aspect;
    fc.targetBox=rect((1-w)/2,.27-ch-.01,w,ch);
    fc.borderRadiusPx=0; fc.borderWidthPx=5; fc.borderColor="#FFFFFF"; fc.opacity=1;
  }
  preset.captions.regionAnchor="canvas"; preset.captions.regionOffsetY=0; preset.captions.positionXNorm=.5;
  preset.captions.verticalPosNorm=Math.min(.87,Math.max(.76,y+h+.045));
  return `NEEDS_REVIEW: Reference R2 sharp panel ${(h*100).toFixed(1)}% height; source width ${(p.crop.width*100).toFixed(1)}%; ${p.separate?"separate camera":"source camera retained or no confirmed camera"}; peripheral HUD regions below 90% coverage: ${p.sideLoss}; ${regionsNote(huds,detection)}`;
}
function regionsNote(huds:NormalizedRect[],detection?:FacecamDetectionResult|null) {
  return `${huds.length?"HUD evidence sampled, inspect every scene":"HUD unknown, review required"}; camera ${detection?.status??"not scanned"}`;
}
