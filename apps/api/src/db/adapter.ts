import type {
  CaptionCue,
  ClipJobSpec,
  ClipRequestStatus,
  CreatorPreset,
  EditPlan,
  FacecamDetectionResult,
  MediaProbeResult,
} from "@open-stream-clipper/contracts";
import type {
  AppSettingsRecord,
  ClipRequestRecord,
  CreatorWorkspace,
  ExportVerificationSummary,
  MediaJobRecord,
  MediaJobStatus,
  MediaSourceRecord,
  ReviewEventRecord,
} from "@open-stream-clipper/contracts/domain";

export interface InternalMediaSourceRecord extends MediaSourceRecord {
  storedPath: string;
}

export interface InternalMediaJobRecord extends MediaJobRecord {
  outputPath?: string | null;
  jobSpec: ClipJobSpec;
}

export interface PresetRecord {
  id: string;
  name: string;
  creatorWorkspaceId?: string | null;
  isSystem: boolean;
  templateId: string;
  spec: CreatorPreset;
  createdAt: string;
  updatedAt: string;
}

export type AnalysisCacheKind = "facecam" | "transcript" | "highlights";

export interface AnalysisCacheEntry {
  cacheKey: string;
  mediaSourceId: string;
  kind: AnalysisCacheKind;
  resultJson: string;
  createdAt: string;
}

export interface ClipRequestFilter {
  status?: ClipRequestStatus;
  creatorWorkspaceId?: string;
  query?: string;
}

export interface PersistenceAdapter {
  migrate(): void;
  close(): void;
  getAppliedMigrations(): string[];
  checkForeignKeys(): boolean;

  creators: {
    list(): CreatorWorkspace[];
    getById(id: string): CreatorWorkspace | null;
    create(creator: CreatorWorkspace): CreatorWorkspace;
    update(
      id: string,
      patch: Partial<
        Pick<
          CreatorWorkspace,
          "name" | "handle" | "platform" | "bio" | "logoAssetId" | "branding" | "defaultPresetId" | "updatedAt"
        >
      >,
    ): CreatorWorkspace | null;
  };

  presets: {
    list(creatorWorkspaceId?: string): PresetRecord[];
    getById(id: string): PresetRecord | null;
    create(preset: PresetRecord): PresetRecord;
    update(id: string, patch: Pick<PresetRecord, "name" | "creatorWorkspaceId" | "templateId" | "spec" | "updatedAt">): PresetRecord | null;
    delete(id: string): boolean;
  };

  mediaSources: {
    list(): InternalMediaSourceRecord[];
    getById(id: string): InternalMediaSourceRecord | null;
    create(source: InternalMediaSourceRecord): InternalMediaSourceRecord;
    updateProbe(id: string, probe: MediaProbeResult): InternalMediaSourceRecord | null;
  };

  clipRequests: {
    list(filter?: ClipRequestFilter): ClipRequestRecord[];
    getById(id: string): ClipRequestRecord | null;
    create(request: ClipRequestRecord): ClipRequestRecord;
    update(
      id: string,
      patch: Partial<{
        title: string;
        sourceMediaId: string | null;
        sourceLabel: string;
        startSeconds: number;
        endSeconds: number;
        durationSeconds: number;
        presetId: string;
        presetOverride: CreatorPreset | null;
        captionCues: CaptionCue[];
        editPlan: EditPlan | null;
        status: ClipRequestRecord["status"];
        approvalStatus: ClipRequestRecord["approvalStatus"];
        reviewNote: string | null;
        latestJobId: string | null;
        outputArtifactName: string | null;
        deliveredAt: string | null;
        updatedAt: string;
      }>,
    ): ClipRequestRecord | null;
  };

  mediaJobs: {
    getById(id: string): InternalMediaJobRecord | null;
    listByClipRequest(clipRequestId: string): InternalMediaJobRecord[];
    listCompleted(): InternalMediaJobRecord[];
    create(job: InternalMediaJobRecord): InternalMediaJobRecord;
    update(
      id: string,
      patch: Partial<{
        status: MediaJobStatus;
        stage: MediaJobRecord["stage"];
        progressPercent: number;
        message: string;
        encoderUsed: string | null;
        outputPath: string | null;
        verification: ExportVerificationSummary | null;
        errorCode: string | null;
        errorMessage: string | null;
        updatedAt: string;
        completedAt: string | null;
      }>,
    ): InternalMediaJobRecord | null;
  };

  reviewEvents: {
    listByClipRequest(clipRequestId: string): ReviewEventRecord[];
    create(event: ReviewEventRecord): ReviewEventRecord;
  };

  settings: {
    get(): AppSettingsRecord | null;
    upsert(settings: AppSettingsRecord, updatedAt: string): AppSettingsRecord;
  };

  analysisCache: {
    get(cacheKey: string): AnalysisCacheEntry | null;
    upsert(entry: AnalysisCacheEntry): AnalysisCacheEntry;
  };
}
