import { expect, it } from "vitest";
import { CAPTION_PRESET_LIBRARY } from "../src/utils/captionPresets";

it("retains distinct phrase, keyword and timed presets", () => {
  const patches = new Map(CAPTION_PRESET_LIBRARY.map(p => [p.id,p.patch]));
  expect(patches.size).toBe(20);
  expect(patches.get("streamer-reaction")).toMatchObject({rotationDeg:-2,highlightMode:"active_color"});
  expect(patches.get("clean-pro")?.highlightMode).toBe("active_color");
  expect(patches.get("keyword-emphasis")?.highlightMode).toBe("keyword");
  expect(patches.get("cinematic-gold")?.highlightMode).toBe("none");
});
