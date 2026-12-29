import { DEFAULT_CLASSIC_STREAMER_PRESET } from "@open-stream-clipper/contracts";
import {
  BLURRED_BACKDROP_PRESET,
  CLASSIC_STREAMER_PRO_PRESET,
  FACECAM_BELOW_PRESET,
  GAMEPLAY_ONLY_PRESET,
  REACTION_FOCUS_PRESET,
  REFERENCE_CINEMA_PRESET,
  SPLIT_VERTICAL_PRESET,
  WIDE_GAMEPLAY_PRESET,
} from "@open-stream-clipper/contracts/domain";
import type { PersistenceAdapter } from "./adapter.js";
import type { RuntimePaths } from "../config/paths.js";

export function seedDatabase(
  db: PersistenceAdapter,
  paths: RuntimePaths,
  options?: { seedDefaultCreator?: boolean },
): void {
  const now = new Date().toISOString();

  const systemPresets = [
    CLASSIC_STREAMER_PRO_PRESET,
    DEFAULT_CLASSIC_STREAMER_PRESET,
    SPLIT_VERTICAL_PRESET,
    FACECAM_BELOW_PRESET,
    WIDE_GAMEPLAY_PRESET,
    REACTION_FOCUS_PRESET,
    GAMEPLAY_ONLY_PRESET,
    REFERENCE_CINEMA_PRESET,
    BLURRED_BACKDROP_PRESET,
  ];

  for (const preset of systemPresets) {
    if (!db.presets.getById(preset.id)) {
      db.presets.create({
        id: preset.id,
        name: preset.name,
        creatorWorkspaceId: null,
        isSystem: true,
        templateId: preset.templateId,
        spec: preset,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  if (!db.settings.get()) {
    db.settings.upsert(
      {
        outputDir: paths.defaultOutputDir,
        allowedSourceDirs: paths.defaultAllowedSourceDirs,
        preferredEncoder: "auto",
        defaultTargetFps: 30,
      },
      now,
    );
  }

  if (options?.seedDefaultCreator !== false && db.creators.list().length === 0) {
    db.creators.create({
      id: "creator-starter",
      name: "Starter Creator",
      handle: "@StarterCreator",
      platform: "twitch",
      bio: "Default workspace ready for local clipping and preset testing.",
      logoAssetId: null,
      logoUrl: null,
      branding: {
        creditText: "via @StarterCreator",
        creditSubtext: "Stream Highlights",
        accentColor: "#8B5CF6",
        facecamBorderColor: "#FFFFFF",
        facecamBorderWidthPx: 5,
        defaultFacecamSourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
        captionPrimaryColor: "#FFFFFF",
        captionHighlightColor: "#FACC15",
      },
      defaultPresetId: "classic-streamer-9x16",
      createdAt: now,
      updatedAt: now,
    });
  }
}
