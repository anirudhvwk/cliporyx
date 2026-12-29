import {describe,it,expect} from "vitest";
import {referenceGeometry,applyReferenceLayout} from "../src/modules/automation/reference-layout.js";
import {DEFAULT_CLASSIC_STREAMER_PRESET} from "@open-stream-clipper/contracts";
describe("reference framing R2",()=>{
 it("matches owner panel rather than a 75% source width",()=>{
   const p=referenceGeometry(1920,1080,[{x:0,y:0,width:.08,height:.08},{x:.92,y:.9,width:.08,height:.1}])!;
   expect(p.panelHeight).toBeGreaterThan(.49); expect(p.panelHeight).toBeLessThanOrEqual(.55); expect(p.sideLoss).toBe(2);
 });
 it("separates camera only outside guarded crop",()=>{
   const cam={x:0,y:0,width:.24,height:.21};
   const p=referenceGeometry(1920,1080,[],cam,true)!;
   expect(p.separate).toBe(true); expect(p.crop.x).toBeGreaterThanOrEqual(.246);
 });
 it("does not split uncertain camera",()=>expect(referenceGeometry(1920,1080,[],{x:0,y:0,width:.24,height:.21},false)?.separate).toBe(false));
 it("preserves wide central HUD if crop conflicts",()=>expect(referenceGeometry(1920,1080,[{x:.1,y:0,width:.8,height:.1}])!.crop.width).toBeGreaterThanOrEqual(.72));
 it("keeps square geometry unchanged",()=>{
  const p=structuredClone(DEFAULT_CLASSIC_STREAMER_PRESET); p.outputAspectRatio="1:1"; p.outputResolution={width:1080,height:1080}; const before=JSON.stringify(p);
  applyReferenceLayout(p,1920,1080,[]); expect(JSON.stringify(p)).toBe(before);
 });
});
