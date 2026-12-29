import { describe, expect, it } from "vitest";
import { cropPreservesHud, safeCameraFreeCrop } from "../src/modules/automation/auto-composition-v2.js";
describe("V2 camera-free crop", () => {
  it("prefers the largest safe strip", () => {
    const r = safeCameraFreeCrop({x:0,y:0,width:.22,height:.14});
    expect(r).not.toBeNull(); expect(r!.y).toBeCloseTo(.152); expect(r!.width).toBe(1);
  });
  it("rejects large central camera and unsafe suggestion", () => {
    expect(safeCameraFreeCrop({x:.3,y:.3,width:.4,height:.4},{x:0,y:0,width:1,height:1})).toBeNull();
  });
  it("rejects invalid geometry", () => { expect(safeCameraFreeCrop({x:-1,y:0,width:.2,height:.2})).toBeNull(); });
  it("flags HUD loss when a side crop clips a protected HUD region", () => {
    expect(cropPreservesHud({x:.22,y:0,width:.78,height:1}, [{x:.01,y:.76,width:.26,height:.22}])).toBe(false);
    expect(cropPreservesHud({x:.22,y:0,width:.78,height:1}, [{x:.73,y:.76,width:.26,height:.22}])).toBe(true);
  });
});
