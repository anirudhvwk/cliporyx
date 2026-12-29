import { describe,it,expect } from "vitest";
import {chooseOwnerFrame} from "../src/modules/automation/owner-framing.js";
describe("owner framing",()=>{
 it("uses 75% with central HUD evidence",()=>expect(chooseOwnerFrame(1920,1080,9/16,[{x:.4,y:.4,width:.2,height:.2}])?.fraction).toBe(.75));
 it("keeps full frame for opposite corner HUD",()=>expect(chooseOwnerFrame(1920,1080,9/16,[{x:0,y:0,width:.1,height:.1},{x:.9,y:.9,width:.1,height:.1}])?.fraction).toBe(1));
 it("does not infer safety from no detections",()=>expect(chooseOwnerFrame(1920,1080,9/16,[])?.fraction).toBe(1));
 it("contains retained camera",()=>expect(chooseOwnerFrame(1920,1080,9/16,[{x:.4,y:.4,width:.2,height:.2}],{x:0,y:0,width:.15,height:.2})?.crop.x).toBe(0));
});
