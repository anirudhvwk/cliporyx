import { trimTimeline } from "../utils/trimTimeline";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  AudioLines,
  Camera,
  CheckCircle2,
  Copy,
  Crop,
  Download,
  Eye,
  Film,
  Layers,
  MessageSquareWarning,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  ScanFace,
  Send,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Upload,
  Wand2,
  ZoomIn,
} from "lucide-react";
import {
  DEFAULT_CLASSIC_STREAMER_PRESET,
  type CaptionCue,
  type CaptionRegionAnchor,
  type CreatorPreset,
  type DirectorProvider,
  type EditingIntensity,
  type EditPlan,
  type EncoderChoice,
  type FacecamDetectionResult,
  type HexColor,
  type HighlightSuggestionResult,
  type NormalizedRect,
  type PlatformSafeProfile,
  type TranscriptResult,
  type VisualQCReport,
} from "@open-stream-clipper/contracts";
import type {
  ClipRequestRecord,
  CreatorWorkspace,
  MediaJobRecord,
  MediaSourceRecord,
  ReviewEventRecord,
} from "@open-stream-clipper/contracts/domain";
import { api, type PresetRecord } from "../api/client";
import { resolveCaptionVerticalPos } from "../utils/captionLayout";
import { applyCaptionPresetPatch, CAPTION_PRESET_LIBRARY } from "../utils/captionPresets";
import { alignTimedWords, cueTokens, editCueText, rebaseCueTiming, validateCueTiming } from "../utils/captionTiming";
import { adaptPresetForAspect, computeGameplayGeometry } from "../utils/facecamGeometry";
import { SourceCropEditor } from "./SourceCropEditor";
import { ApprovalStatusBadge, RequestStatusBadge } from "./StatusBadge";
import { StudioTimeline } from "./StudioTimeline";
import { VerticalCanvasPreview } from "./VerticalCanvasPreview";
import { WordStyleInspector } from "./WordStyleInspector";

interface VideoStudioViewProps {
  creators: CreatorWorkspace[];
  presets: PresetRecord[];
  mediaSources: MediaSourceRecord[];
  clipRequests: ClipRequestRecord[];
  activeClipId: string | null;
  activePresetId: string | null;
  selectedCreatorId: string | null;
  onSelectClip: (clipId: string | null) => void;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

type RailTool = "media" | "ai" | "layout" | "captions" | "effects" | "audio";
type InspectorTab = "layout" | "captions" | "branding" | "director" | "review";

export function VideoStudioView({
  creators,
  presets,
  mediaSources,
  clipRequests,
  activeClipId,
  activePresetId,
  selectedCreatorId,
  onSelectClip,
  onRefresh,
  onDirtyChange,
}: VideoStudioViewProps) {
  const activeClip = clipRequests.find((c) => c.id === activeClipId) ?? null;

  const [creatorId, setCreatorId] = useState(
    activeClip?.creatorWorkspaceId ?? selectedCreatorId ?? creators[0]?.id ?? "",
  );
  const [presetId, setPresetId] = useState(
    activeClip?.presetId ?? activePresetId ?? presets[0]?.id ?? "classic-streamer-9x16",
  );
  const [workingPreset, setWorkingPresetRaw] = useState<CreatorPreset>(
    structuredClone(DEFAULT_CLASSIC_STREAMER_PRESET),
  );
  const [editInstruction, setEditInstruction] = useState("");
  const [undoStack, setUndoStack] = useState<CreatorPreset[]>([]);
  const [redoStack, setRedoStack] = useState<CreatorPreset[]>([]);

  const savedPresetSnapshot = useRef(JSON.stringify(DEFAULT_CLASSIC_STREAMER_PRESET));

  function setWorkingPreset(
    updater: CreatorPreset | ((prev: CreatorPreset) => CreatorPreset),
    recordHistory = true,
  ) {
    setWorkingPresetRaw((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (recordHistory && next !== prev) {
        setUndoStack((hist) => [...hist.slice(-24), structuredClone(prev)]);
        setRedoStack([]);
      }
      return next;
    });
  }

  function handleUndoPreset() {
    setUndoStack((hist) => {
      if (hist.length === 0) return hist;
      const last = hist[hist.length - 1];
      setWorkingPresetRaw((curr) => {
        setRedoStack((r) => [...r.slice(-24), structuredClone(curr)]);
        return last;
      });
      return hist.slice(0, -1);
    });
  }

  function handleRedoPreset() {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const next = r[r.length - 1];
      setWorkingPresetRaw((curr) => {
        setUndoStack((hist) => [...hist.slice(-24), structuredClone(curr)]);
        return next;
      });
      return r.slice(0, -1);
    });
  }

  function handleResetPreset() {
    const saved = presets.find((p) => p.id === presetId)?.spec ?? DEFAULT_CLASSIC_STREAMER_PRESET;
    setWorkingPreset(structuredClone(saved));
    setBannerMsg(`Reset edits back to saved '${workingPreset.name}'.`);
  }

  const [sourceMediaId, setSourceMediaId] = useState<string>(activeClip?.sourceMediaId ?? "");
  const [title, setTitle] = useState(activeClip?.title ?? "Highlight Vertical Clip");
  const [startSeconds, setStartSeconds] = useState(activeClip?.startSeconds ?? 0);
  const [endSeconds, setEndSeconds] = useState(activeClip?.endSeconds ?? 5);

  const [captionHistory, dispatchCaptionHistory] = useReducer(
    (
      state: { cues: CaptionCue[]; undo: CaptionCue[][]; redo: CaptionCue[][] },
      action:
        | { type: "set" | "reset"; value: CaptionCue[] | ((current: CaptionCue[]) => CaptionCue[]) }
        | { type: "undo" | "redo" },
    ) => {
      if (action.type === "undo") {
        const cues = state.undo.at(-1);
        return cues ? { cues, undo: state.undo.slice(0, -1), redo: [...state.redo, state.cues] } : state;
      }
      if (action.type === "redo") {
        const cues = state.redo.at(-1);
        return cues ? { cues, undo: [...state.undo, state.cues], redo: state.redo.slice(0, -1) } : state;
      }
      if (!("value" in action)) return state;
      const cues = typeof action.value === "function" ? action.value(state.cues) : action.value;
      return action.type === "reset"
        ? { cues, undo: [], redo: [] }
        : { cues, undo: [...state.undo.slice(-49), state.cues], redo: [] };
    },
    { cues: activeClip?.captionCues ?? [], undo: [], redo: [] },
  );
  const captionCues = captionHistory.cues;
  const savedCaptionDraft = useRef(JSON.stringify(activeClip?.captionCues ?? []));
  const [saveTick, setSaveTick] = useState(0);

  const isDirty = useMemo(() => {
    const capDirty = savedCaptionDraft.current !== JSON.stringify(captionCues);
    const presetDirty = savedPresetSnapshot.current !== JSON.stringify(workingPreset);
    return capDirty || presetDirty;
  }, [captionCues, workingPreset, saveTick]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (savedCaptionDraft.current !== JSON.stringify(captionCues)) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [captionCues]);

  const setCaptionCues = useCallback(
    (value: CaptionCue[] | ((current: CaptionCue[]) => CaptionCue[])) =>
      dispatchCaptionHistory({ type: "set", value }),
    [],
  );

  const [playing, setPlaying] = useState(false);
  const [selectedCue, setSelectedCue] = useState<number | null>(null);
  const [selectedWordIndex, setSelectedWordIndex] = useState<number | null>(null);
  const [selectedZoomIndex, setSelectedZoomIndex] = useState<number | null>(null);
  const [simulateEditPlan, setSimulateEditPlan] = useState(true);

  const stopJobEvents = useRef<(() => void) | null>(null);
  const justCreatedClipIdRef = useRef<string | null>(null);
  useEffect(() => () => stopJobEvents.current?.(), [activeClipId]);

  const [activeRail, setActiveRail] = useState<RailTool>("media");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("layout");
  const [stageMode, setStageMode] = useState<"edit" | "exact" | "crop" | "preview">("edit");
  const [previewZoom, setPreviewZoom] = useState(1);
  const [exactFrameUrl, setExactFrameUrl] = useState<string | null>(null);
  const [exactFrameBusy, setExactFrameBusy] = useState(false);

  const [timelineThumbnails, setTimelineThumbnails] = useState<string[]>([]);
  const [timelineWaveform, setTimelineWaveform] = useState<number[]>([]);

  const [detectedSourceDims, setDetectedSourceDims] = useState<{ width: number; height: number } | null>(null);
  const [showSafeAreas, setShowSafeAreas] = useState(true);
  const [selectedOverlay, setSelectedOverlay] = useState<
    "gameplay" | "facecam" | "logo" | "credit" | "captions" | null
  >("facecam");
  const [encoderChoice, setEncoderChoice] = useState<EncoderChoice>("auto");

  const [newPresetName, setNewPresetName] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [activeJob, setActiveJob] = useState<MediaJobRecord | null>(null);
  const [reviewEvents, setReviewEvents] = useState<ReviewEventRecord[]>([]);
  const [libraryFiles, setLibraryFiles] = useState<Array<{ displayName: string; filePath: string; sizeBytes: number }>>([]);
  const [busy, setBusy] = useState(false);
  const [detectBusy, setDetectBusy] = useState(false);
  const [highlightBusy, setHighlightBusy] = useState(false);
  const [highlightTargetSec, setHighlightTargetSec] = useState(28);
  const [highlightCount, setHighlightCount] = useState(5);
  const [highlightUseSpeech, setHighlightUseSpeech] = useState(true);
  const [highlightResult, setHighlightResult] = useState<(HighlightSuggestionResult & { cached?: boolean }) | null>(null);
  const [asrBusy, setAsrBusy] = useState(false);
  const [asrModel, setAsrModel] = useState<"tiny" | "base" | "small" | "medium">("base");
  const [asrLang, setAsrLang] = useState<"auto" | "en" | "hi" | "translate-en">("auto");
  const [asrHinglish, setAsrHinglish] = useState(false);
  const [clipScrubSeconds, setClipScrubSeconds] = useState(0);
  const [transcriptMeta, setTranscriptMeta] = useState<(TranscriptResult & { cached?: boolean }) | null>(null);
  const [facecamDetection, setFacecamDetection] = useState<(FacecamDetectionResult & { cached?: boolean }) | null>(null);
  const [editPlanHistory, dispatchEditPlanHistory] = useReducer(
    (
      state: { plan: EditPlan | null; undo: Array<EditPlan | null>; redo: Array<EditPlan | null> },
      action:
        | { type: "set" | "reset"; value: EditPlan | null }
        | { type: "undo" | "redo" },
    ) => {
      if (action.type === "undo") {
        const prev = state.undo.at(-1);
        return prev !== undefined
          ? { plan: prev, undo: state.undo.slice(0, -1), redo: [...state.redo.slice(-24), state.plan] }
          : state;
      }
      if (action.type === "redo") {
        const nxt = state.redo.at(-1);
        return nxt !== undefined
          ? { plan: nxt, undo: [...state.undo.slice(-24), state.plan], redo: state.redo.slice(0, -1) }
          : state;
      }
      if (!("value" in action)) return state;
      return action.type === "reset"
        ? { plan: action.value, undo: [], redo: [] }
        : { plan: action.value, undo: [...state.undo.slice(-24), state.plan], redo: [] };
    },
    { plan: activeClip?.editPlan ?? null, undo: [], redo: [] },
  );
  const editPlan = editPlanHistory.plan;
  const setEditPlan = useCallback((value: EditPlan | null) => {
    dispatchEditPlanHistory({ type: "set", value });
  }, []);
  const [aiIntensity, setAiIntensity] = useState<EditingIntensity>("balanced");
  const [aiProvider, setAiProvider] = useState<DirectorProvider>("local-deterministic");
  const [allowExternalTransfer, setAllowExternalTransfer] = useState(false);
  const [removeDeadSpace, setRemoveDeadSpace] = useState(false);
  const [colorEnhance, setColorEnhance] = useState(false);
  const [normalizeLoudness, setNormalizeLoudness] = useState(true);
  const [providerQual, setProviderQual] = useState<Record<string, unknown> | null>(null);
  const [directorBusy, setDirectorBusy] = useState(false);
  const [qcProfile, setQcProfile] = useState<PlatformSafeProfile>("generic-9x16");
  const [qcReport, setQcReport] = useState<VisualQCReport | null>(null);
  const [qcBusy, setQcBusy] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeCreator = useMemo(
    () => creators.find((c) => c.id === creatorId) ?? creators[0] ?? null,
    [creators, creatorId],
  );
  const activeSource = useMemo(
    () => mediaSources.find((s) => s.id === sourceMediaId) ?? null,
    [mediaSources, sourceMediaId],
  );
  const sourceDimensions = useMemo(() => {
    const stream = activeSource?.probe?.videoStreams?.[0];
    if (stream && stream.width > 0 && stream.height > 0) {
      return { width: stream.width, height: stream.height };
    }
    return detectedSourceDims ?? { width: 1920, height: 1080 };
  }, [activeSource, detectedSourceDims]);

  const clipDuration = Math.max(0.5, Number((endSeconds - startSeconds).toFixed(3)));

  useEffect(() => {
    setDetectedSourceDims(null);
    setFacecamDetection(null);
    setHighlightResult(null);
    setTranscriptMeta(null);
    setClipScrubSeconds(0);
    setExactFrameUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, [sourceMediaId]);

  // Load cached timeline thumbnails & waveform when source or trim range changes
  useEffect(() => {
    if (!sourceMediaId || endSeconds <= startSeconds) {
      setTimelineThumbnails([]);
      setTimelineWaveform([]);
      return;
    }
    let cancelled = false;
    void api
      .getTimelineAssets(sourceMediaId, startSeconds, endSeconds)
      .then((res) => {
        if (cancelled) return;
        setTimelineThumbnails(res.thumbnailUrls ?? []);
        setTimelineWaveform(res.waveform ?? []);
      })
      .catch(() => {
        if (!cancelled) {
          setTimelineThumbnails([]);
          setTimelineWaveform([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sourceMediaId, startSeconds, endSeconds]);

  useEffect(() => {
    void api.listMediaLibrary().then((res) => setLibraryFiles(res.libraryFiles)).catch(() => {});
  }, [mediaSources.length]);

  useEffect(() => {
    if (!activeClipId) return;
    if (justCreatedClipIdRef.current === activeClipId) {
      justCreatedClipIdRef.current = null;
      return;
    }
    let cancelled = false;
    void api
      .getClipRequestDetail(activeClipId)
      .then((detail) => {
        if (cancelled) return;
        const req = detail?.clipRequest;
        if (!req) return;
        setCreatorId(req.creatorWorkspaceId);
        setPresetId(req.presetId);
        setSourceMediaId(req.sourceMediaId ?? "");
        setTitle(req.title);
        setStartSeconds(req.startSeconds);
        setEndSeconds(req.endSeconds);
        savedCaptionDraft.current = JSON.stringify(req.captionCues ?? []);
        dispatchCaptionHistory({ type: "reset", value: req.captionCues ?? [] });
        setPlaying(false);
        setSelectedCue(null);
        setSelectedWordIndex(null);
        const presetObj = presets.find((p) => p.id === req.presetId);
        const loadedPreset = structuredClone(
          req.presetOverride ?? presetObj?.spec ?? DEFAULT_CLASSIC_STREAMER_PRESET,
        );
        savedPresetSnapshot.current = JSON.stringify(loadedPreset);
        setWorkingPreset(loadedPreset, false);
        dispatchEditPlanHistory({ type: "reset", value: req.editPlan ?? null });
        setActiveJob(detail.jobs[0] ?? null);
        setReviewEvents(detail.reviewEvents);
      })
      .catch((error: Error) => {
        if (!cancelled) setErrorMsg(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [activeClipId]);

  useEffect(() => {
    if (activePresetId && !activeClipId) {
      const found = presets.find((p) => p.id === activePresetId);
      if (found) {
        setPresetId(found.id);
        const cloned = structuredClone(found.spec);
        savedPresetSnapshot.current = JSON.stringify(cloned);
        setWorkingPreset(cloned, false);
      }
    }
  }, [activePresetId, activeClipId, presets]);

  // Keyboard shortcuts: Space (play/pause), ArrowLeft/Right (frame step), Ctrl+S (save), Ctrl+Z/Y (undo/redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void ensureClipRequestRecord()
          .then(() => setBannerMsg("Clip saved."))
          .catch((err: Error) => setErrorMsg(err.message));
        return;
      }
      if (isInput) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (undoStack.length > 0) handleUndoPreset();
        else if (editPlanHistory.undo.length > 0) dispatchEditPlanHistory({ type: "undo" });
        else if (captionHistory.undo.length > 0) dispatchCaptionHistory({ type: "undo" });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
        e.preventDefault();
        if (redoStack.length > 0) handleRedoPreset();
        else if (editPlanHistory.redo.length > 0) dispatchEditPlanHistory({ type: "redo" });
        else if (captionHistory.redo.length > 0) dispatchCaptionHistory({ type: "redo" });
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        if (sourceMediaId) setPlaying((p) => !p);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setPlaying(false);
        setClipScrubSeconds((t) => Math.max(0, Number((t - 1 / workingPreset.targetFps).toFixed(3))));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setPlaying(false);
        setClipScrubSeconds((t) =>
          Math.min(clipDuration, Number((t + 1 / workingPreset.targetFps).toFixed(3))),
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  function handleSelectPreset(nextId: string) {
    setPresetId(nextId);
    const found = presets.find((p) => p.id === nextId);
    if (found) {
      const cloned = structuredClone(found.spec);
      if (activeCreator && cloned.creditPanel.enabled && cloned.creditPanel.text.includes("@CreatorHandle")) {
        cloned.creditPanel.text = activeCreator.branding.creditText || activeCreator.handle;
      }
      setWorkingPreset(cloned, false);
      setUndoStack([]);
      setRedoStack([]);
    }
  }

  async function handleFetchExactFrame() {
    if (!sourceMediaId) {
      setErrorMsg("Select or upload a recording to render an exact engine frame.");
      return;
    }
    setExactFrameBusy(true);
    setErrorMsg(null);
    try {
      const url = await api.renderPreviewFrameBlob(sourceMediaId, {
        startSeconds,
        endSeconds,
        clipTimeSeconds: clipScrubSeconds,
        preset: workingPreset,
        captionCues,
        editPlan,
      });
      setExactFrameUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setStageMode("exact");
      setBannerMsg(`Rendered exact ${workingPreset.outputResolution.width}×${workingPreset.outputResolution.height} engine frame at ${clipScrubSeconds.toFixed(2)}s.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setExactFrameBusy(false);
    }
  }

  async function handleUploadSource(file: File) {
    setBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const { mediaSource } = await api.uploadMedia(file);
      await onRefresh();
      setSourceMediaId(mediaSource.id);
      savedCaptionDraft.current = "[]";
      dispatchCaptionHistory({ type: "reset", value: [] });
      if (mediaSource.probe?.durationSeconds) {
        setStartSeconds(0);
        setEndSeconds(Number(Math.min(15, mediaSource.probe.durationSeconds).toFixed(2)));
      }
      setBannerMsg(`Uploaded '${mediaSource.displayName}' and probed metadata via FFprobe.`);
      void runFacecamDetection(mediaSource.id, false, { silentError: true });
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterLibraryFile(filePath: string) {
    if (!filePath) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const { mediaSource } = await api.registerLocalMedia(filePath);
      await onRefresh();
      setSourceMediaId(mediaSource.id);
      savedCaptionDraft.current = "[]";
      dispatchCaptionHistory({ type: "reset", value: [] });
      if (mediaSource.probe?.durationSeconds) {
        setStartSeconds(0);
        setEndSeconds(Number(Math.min(15, mediaSource.probe.durationSeconds).toFixed(2)));
      }
      setBannerMsg(`Loaded '${mediaSource.displayName}'.`);
      void runFacecamDetection(mediaSource.id, false, { silentError: true });
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runFacecamDetection(
    targetSourceId = sourceMediaId,
    useClipRange = true,
    opts?: { refresh?: boolean; silentError?: boolean },
  ) {
    if (!targetSourceId) return;
    setDetectBusy(true);
    if (!opts?.silentError) setErrorMsg(null);
    try {
      const payload =
        useClipRange && endSeconds > startSeconds
          ? { startSeconds, endSeconds, sampleCount: 11, refresh: Boolean(opts?.refresh) }
          : { sampleCount: 11, refresh: Boolean(opts?.refresh) };
      const { detection, cached } = await api.detectFacecam(targetSourceId, payload);
      setFacecamDetection({ ...detection, cached });
    } catch (err) {
      if (!opts?.silentError) setErrorMsg((err as Error).message);
    } finally {
      setDetectBusy(false);
    }
  }

  async function runHighlightSuggestions(refresh = false) {
    if (!sourceMediaId) {
      setErrorMsg("Select or upload a local recording before analyzing highlights.");
      return;
    }
    setHighlightBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const { highlights, cached } = await api.suggestHighlights(sourceMediaId, {
        targetDurationSeconds: highlightTargetSec,
        minDurationSeconds: Math.max(8, Math.min(15, highlightTargetSec - 8)),
        maxDurationSeconds: Math.max(highlightTargetSec + 12, 35),
        candidateCount: highlightCount,
        includeSpeech: highlightUseSpeech,
        refresh,
      });
      setHighlightResult({ ...highlights, cached });
      setBannerMsg(
        `Found ${highlights.candidates.length} highlight candidate(s) (${Math.round(highlights.analysisMs)} ms${cached ? ", cached" : ""}).`,
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setHighlightBusy(false);
    }
  }

  async function handleGenerateCaptions() {
    if (!sourceMediaId) {
      setErrorMsg("Select or upload a local recording before transcribing.");
      return;
    }
    setAsrBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const { transcript, cached } = await api.transcribeClip(sourceMediaId, {
        startSeconds,
        endSeconds,
        model: asrModel,
        language: asrLang,
        hinglish: asrHinglish,
        profanityFilter: Boolean(workingPreset.captions.profanityFilter),
        maxWordsPerLine: workingPreset.captions.maxWordsPerLine,
        maxCharsPerCue: workingPreset.captions.maxCharsPerCue ?? 28,
        maxPauseSeconds: workingPreset.captions.maxPauseSeconds ?? 0.6,
        breakOnSentenceEnd: workingPreset.captions.breakOnSentenceEnd ?? true,
        cueHoldMs: workingPreset.captions.cueHoldMs ?? 150,
      });
      setTranscriptMeta({ ...transcript, cached });
      setCaptionCues(transcript.cues);
      if (transcript.cues.length > 0) {
        setSelectedCue(0);
        setClipScrubSeconds(Number((transcript.cues[0].startSeconds + 0.05).toFixed(2)));
        const reviewCount = transcript.cues.filter((c) => c.needsReview).length;
        setBannerMsg(
          `Generated ${transcript.cues.length} caption phrase(s) (${transcript.displayLanguage}, ${transcript.backendUsed}${cached ? ", cached" : ""})${reviewCount ? ` • ${reviewCount} flagged for review` : ""}.`,
        );
      } else {
        setBannerMsg(
          transcript.noSpeechReason || "No confident intelligible speech detected in this interval.",
        );
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setAsrBusy(false);
    }
  }

  function applyDetectedFacecamSuggestion(includeGameplayCrop = false) {
    if (!facecamDetection) return;
    if (facecamDetection.status === "detected" && facecamDetection.sourceBox) {
      const recAspect = facecamDetection.suggestedComposition.recommendedFacecamAspect;
      setWorkingPreset((p) => ({
        ...p,
        facecam: {
          ...p.facecam,
          enabled: true,
          sourceBox: facecamDetection.sourceBox!,
          aspectRatio: recAspect ?? p.facecam.aspectRatio,
        },
        gameplay:
          includeGameplayCrop && facecamDetection.suggestedComposition.recommendedGameplaySourceBox
            ? { ...p.gameplay, sourceBox: facecamDetection.suggestedComposition.recommendedGameplaySourceBox }
            : p.gameplay,
      }));
      setBannerMsg(
        `Applied detected ${facecamDetection.placement || ""} facecam crop (${Math.round(facecamDetection.confidence * 100)}% confidence).`,
      );
    } else if (facecamDetection.status === "not_detected") {
      setWorkingPreset((p) => ({
        ...p,
        facecam: { ...p.facecam, enabled: false },
        gameplay: { ...p.gameplay, sourceBox: null },
      }));
      setBannerMsg("Disabled facecam overlay based on zero detected webcam frames.");
    }
  }

  async function handleSavePresetUpdate() {
    setBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      await api.updatePreset(presetId, { spec: workingPreset });
      await onRefresh();
      savedPresetSnapshot.current = JSON.stringify(workingPreset);
      setBannerMsg(`Updated preset '${workingPreset.name}'.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDuplicatePreset() {
    const dupName = `${workingPreset.name} Copy`;
    setBusy(true);
    setErrorMsg(null);
    try {
      const { preset } = await api.createPreset({
        name: dupName,
        creatorWorkspaceId: creatorId || null,
        spec: { ...workingPreset, name: dupName },
      });
      await onRefresh();
      setPresetId(preset.id);
      savedPresetSnapshot.current = JSON.stringify(preset.spec);
      setWorkingPreset(structuredClone(preset.spec), false);
      setUndoStack([]);
      setRedoStack([]);
      setBannerMsg(`Duplicated preset as '${preset.name}'.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRenameActivePreset() {
    const targetName = newPresetName.trim();
    if (!targetName) {
      setErrorMsg("Enter a new name in the preset name field before renaming.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = { ...workingPreset, name: targetName };
      await api.updatePreset(presetId, { name: targetName, spec: updated });
      await onRefresh();
      savedPresetSnapshot.current = JSON.stringify(updated);
      setWorkingPreset(updated, false);
      setNewPresetName("");
      setBannerMsg(`Renamed preset to '${targetName}'.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCustomPreset() {
    const activeRecord = presets.find((p) => p.id === presetId);
    if (!activeRecord || activeRecord.isSystem) {
      setErrorMsg("System presets are protected; select a custom preset to delete.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.deletePreset(presetId);
      await onRefresh();
      const fallback = presets.find((p) => p.id !== presetId) ?? presets[0];
      if (fallback) {
        setPresetId(fallback.id);
        savedPresetSnapshot.current = JSON.stringify(fallback.spec);
        setWorkingPreset(structuredClone(fallback.spec), false);
      }
      setBannerMsg(`Deleted custom preset '${activeRecord.name}'.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function handleExportPresetJson() {
    const blob = new Blob([JSON.stringify(workingPreset, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${workingPreset.id || "custom-preset"}.osc-preset.json`;
    a.click();
    URL.revokeObjectURL(url);
    setBannerMsg(`Exported '${workingPreset.name}' JSON preset.`);
  }

  async function handleImportPresetJson(file: File) {
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const raw = JSON.parse(await file.text()) as Partial<CreatorPreset>;
      if (
        !raw ||
        typeof raw !== "object" ||
        typeof raw.name !== "string" ||
        !raw.gameplay ||
        !raw.facecam ||
        !raw.captions ||
        typeof raw.gameplay.fitMode !== "string" ||
        typeof raw.facecam.targetBox?.width !== "number"
      ) {
        throw new Error("Invalid preset JSON structure: missing required gameplay, facecam, or captions fields.");
      }
      const importedSpec: CreatorPreset = {
        ...structuredClone(DEFAULT_CLASSIC_STREAMER_PRESET),
        ...raw,
        id: raw.id || `imported-${Date.now()}`,
      };
      setWorkingPreset(importedSpec);
      setBannerMsg(`Imported layout preset JSON '${importedSpec.name}' (previewed live).`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleSaveAsNewPreset() {
    const cleanName = newPresetName.trim() || `${workingPreset.name} Custom`;
    setBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const { preset } = await api.createPreset({
        name: cleanName,
        creatorWorkspaceId: creatorId || null,
        spec: workingPreset,
      });
      await onRefresh();
      setPresetId(preset.id);
      savedPresetSnapshot.current = JSON.stringify(preset.spec);
      setWorkingPreset(structuredClone(preset.spec));
      setNewPresetName("");
      setBannerMsg(`Saved reusable preset '${preset.name}'.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function ensureClipRequestRecord(): Promise<ClipRequestRecord> {
    if (!creatorId) throw new Error("Please select or create a creator workspace first.");
    if (!sourceMediaId) throw new Error("Please upload or select a local recording first.");
    if (endSeconds <= startSeconds) throw new Error("End timestamp must be greater than start timestamp.");
    const probedDur = activeSource?.probe?.durationSeconds;
    if (probedDur && probedDur > 0 && endSeconds > probedDur + 0.05) {
      throw new Error(
        `End timestamp (${endSeconds}s) exceeds source recording duration (${probedDur.toFixed(2)}s).`,
      );
    }
    const timingError = validateCueTiming(captionCues, endSeconds - startSeconds);
    if (timingError) throw new Error(timingError);

    if (activeClip) {
      const { clipRequest } = await api.updateClipRequest(activeClip.id, {
        title: title.trim() || "Vertical Clip",
        sourceMediaId,
        startSeconds,
        endSeconds,
        presetId,
        presetOverride: workingPreset,
        captionCues,
      });
      if (editPlan) {
        await api.updateClipEditPlan(activeClip.id, editPlan);
      }
      savedCaptionDraft.current = JSON.stringify(captionCues);
      savedPresetSnapshot.current = JSON.stringify(workingPreset);
      setSaveTick((v) => v + 1);
      return clipRequest;
    }

    const { clipRequest } = await api.createClipRequest({
      title: title.trim() || "Vertical Clip",
      sourcePlatform: "studio",
      sourceMediaId,
      startSeconds,
      endSeconds,
      creatorWorkspaceId: creatorId,
      presetId,
      presetOverride: workingPreset,
      captionCues,
    });
    if (editPlan) {
      await api.updateClipEditPlan(clipRequest.id, editPlan);
    }
    savedCaptionDraft.current = JSON.stringify(captionCues);
    savedPresetSnapshot.current = JSON.stringify(workingPreset);
    setSaveTick((v) => v + 1);
    justCreatedClipIdRef.current = clipRequest.id;
    onSelectClip(clipRequest.id);
    return clipRequest;
  }

  async function handleRunAiDirector() {
    setDirectorBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const req = await ensureClipRequestRecord();
      const res = await api.aiDirectClip(req.id, {
        intensity: aiIntensity,
        provider: aiProvider,
        model: aiProvider === "openai-compatible" ? "auto" : undefined,
        allowExternalTransfer,
        removeDeadSpace,
        colorEnhance,
        normalizeLoudness,
      });
      setEditPlan(res.editPlan);
      // Provenance + summary banner updated together after applying recommended caption preset.
      if (res.clipRequest.captionCues?.length) {
        setCaptionCues(res.clipRequest.captionCues);
      }
      const capRecId = res.editPlan.recommendation.recommendedCaptionPresetId;
      const capPreset = CAPTION_PRESET_LIBRARY.find((p) => p.id === capRecId);
      if (capPreset) {
        setWorkingPreset((p) => ({
          ...p,
          captions: {
            ...applyCaptionPresetPatch(p.captions, capRecId),
            verticalPosNorm: res.editPlan.recommendation.recommendedCaptionVerticalPosNorm,
          },
        }));
      }
      setBannerMsg(
        `AI Director · ${res.editPlan.recommendation.providerUsed} / ${res.editPlan.recommendation.modelUsed} (${aiIntensity}): ${res.editPlan.zoomEvents.length} zooms, preset '${capRecId}'${res.editPlan.recommendation.fallbackReason ? ` · fallback: ${res.editPlan.recommendation.fallbackReason}` : ""}.`,
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDirectorBusy(false);
    }
  }

  async function handleQualifyProvider() {
    setErrorMsg(null);
    try {
      const res = await api.qualifyAiProvider({ provider: aiProvider, allowExternalTransfer });
      setProviderQual(res.qualification);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleRunVisualQc(autoFix: boolean, stressTest = false) {
    setQcBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const req = await ensureClipRequestRecord();
      const res = await api.runVisualQc(req.id, {
        profile: workingPreset.outputAspectRatio === "1:1" ? "generic-1x1" : qcProfile,
        autoFix,
        stressTest,
        preset: workingPreset,
      });
      setQcReport(res.report);
      if (autoFix && res.report.autoCorrectionsApplied.length > 0) {
        setWorkingPreset(structuredClone(res.preset));
        setBannerMsg(`Visual QC applied ${res.report.autoCorrectionsApplied.length} bounded auto-correction(s).`);
      } else {
        setBannerMsg(
          `Visual QC (${qcProfile}): ${res.report.passed && !res.report.needsHumanReview ? "PASSED" : "NEEDS ATTENTION"}.`,
        );
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setQcBusy(false);
    }
  }

  async function handleRenderClip() {
    setBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const req = await ensureClipRequestRecord();
      const { job } = await api.renderClipRequest(req.id, {
        presetOverride: workingPreset,
        captionCues,
        startSeconds,
        endSeconds,
        encoder: encoderChoice,
      });
      setActiveJob(job);
      setInspectorTab("review");
      await onRefresh();

      stopJobEvents.current?.();
      stopJobEvents.current = api.subscribeJobEvents(job.id, (updatedJob) => {
        setActiveJob(updatedJob);
        if (updatedJob.status === "COMPLETED") {
          setBusy(false);
          setStageMode("preview");
          setBannerMsg("Render complete and verified. Ready for review & approval.");
          void onRefresh();
          void api.getClipRequestDetail(req.id).then((d) => setReviewEvents(d.reviewEvents));
        } else if (updatedJob.status === "FAILED") {
          setBusy(false);
          setErrorMsg(updatedJob.errorMessage || "Render failed.");
          void onRefresh();
        }
      });
    } catch (err) {
      setBusy(false);
      setErrorMsg((err as Error).message);
    }
  }

  async function handleReviewAction(action: "approve" | "changes" | "deliver") {
    if (!activeClip) return;
    setBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      if (action === "approve") {
        await api.approveClipRequest(activeClip.id, reviewNote.trim() || "Approved in Studio");
        setBannerMsg("Clip approved. Ready for final delivery.");
      } else if (action === "changes") {
        await api.requestClipChanges(activeClip.id, reviewNote.trim() || "Adjust overlays & re-render");
        setStageMode("edit");
        setBannerMsg("Corrections requested. Adjust settings and re-render.");
      } else {
        await api.deliverClipRequest(activeClip.id, reviewNote.trim() || "Delivered from Studio");
        setBannerMsg("Clip marked DELIVERED.");
      }
      await onRefresh();
      const detail = await api.getClipRequestDetail(activeClip.id);
      setReviewEvents(detail.reviewEvents);
      setReviewNote("");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function applyRegionAnchor(anchor: CaptionRegionAnchor) {
    setWorkingPreset((p) => {
      const gp = computeGameplayGeometry(
        p.gameplay,
        sourceDimensions.width,
        sourceDimensions.height,
        p.outputResolution.width || 1080,
        p.outputResolution.height || 1920,
      );
      const gpY = (gp.dstY + gp.fitDstY) / (p.outputResolution.height || 1920);
      const gpH = gp.fitDstH / (p.outputResolution.height || 1920);
      const nextCap = { ...p.captions, regionAnchor: anchor, regionOffsetY: 0 };
      nextCap.verticalPosNorm = resolveCaptionVerticalPos(nextCap, gpY, gpH);
      return { ...p, captions: nextCap };
    });
  }

  const maxDuration = activeSource?.probe?.durationSeconds ?? 60;
  const sourceStreamUrl = sourceMediaId ? `/api/v1/media/stream/${encodeURIComponent(sourceMediaId)}` : null;
  const renderedVideoUrl =
    activeJob?.status === "COMPLETED" ? `/api/v1/exports/${encodeURIComponent(activeJob.id)}/video` : null;

  const railItems: Array<{ id: RailTool; label: string; Icon: typeof Film; tab: InspectorTab }> = [
    { id: "media", label: "Media", Icon: Film, tab: "layout" },
    { id: "ai", label: "AI Edit", Icon: Wand2, tab: "director" },
    { id: "layout", label: "Layout", Icon: Layers, tab: "layout" },
    { id: "captions", label: "Captions", Icon: Type, tab: "captions" },
    { id: "effects", label: "Effects", Icon: Sparkles, tab: "director" },
    { id: "audio", label: "Audio", Icon: AudioLines, tab: "director" },
  ];

  const activeCueObj = selectedCue !== null ? captionCues[selectedCue] : null;
  const activeZoomObj =
    selectedZoomIndex !== null && editPlan ? editPlan.zoomEvents[selectedZoomIndex] ?? null : null;

  return (
    <div className="studio-workspace">
      {/* TOP TOOLBAR */}
      <div className="studio-toolbar">
        <div className="row" style={{ minWidth: 0, flex: 1 }}>
          <span className="muted" style={{ fontSize: 11.5, fontWeight: 600 }}>Video Studio</span>
          <input
            className="input"
            aria-label="Clip Title"
            style={{ maxWidth: 220, padding: "4px 8px", fontSize: 12.5, fontWeight: 600 }}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Clip title"
          />
          {isDirty ? (
            <span className="badge badge-warning">Unsaved edits</span>
          ) : (
            <span className="badge badge-neutral">Saved</span>
          )}
          {activeClip && (
            <>
              <RequestStatusBadge status={activeClip.status} />
              <ApprovalStatusBadge status={activeClip.approvalStatus} />
            </>
          )}
        </div>

        <div className="row" style={{ gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setDrawerOpen((v) => !v)}
            title="Toggle Left Panel"
          >
            {drawerOpen ? <PanelLeftClose size={13} /> : <PanelLeftOpen size={13} />}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            title="Save clip (Ctrl+S)"
            onClick={() =>
              void ensureClipRequestRecord()
                .then(() => setBannerMsg("Clip saved."))
                .catch((err: Error) => setErrorMsg(err.message))
            }
          >
            <Save size={12} />
            Save clip
          </button>
          <button
            type="button"
            className="btn btn-sm"
            title="Undo preset edit"
            disabled={undoStack.length === 0}
            onClick={handleUndoPreset}
          >
            <Undo2 size={12} />
            Undo
          </button>
          <button
            type="button"
            className="btn btn-sm"
            title="Redo preset edit"
            disabled={redoStack.length === 0}
            onClick={handleRedoPreset}
          >
            <Redo2 size={12} />
            Redo
          </button>
          <button type="button" className="btn btn-sm" title="Reset to saved preset" onClick={handleResetPreset}>
            <RotateCcw size={12} />
            Reset
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              onSelectClip(null);
              setActiveJob(null);
              setEditPlan(null);
              setTitle("New Studio Clip");
              setStageMode("edit");
            }}
          >
            <Plus size={12} />
            Fresh Clip
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy || activeClip?.status === "DELIVERED"}
            onClick={() => void handleRenderClip()}
          >
            <Play size={12} />
            {busy ? "Rendering..." : activeClip?.status === "DELIVERED" ? "Delivered" : `Render ${workingPreset.outputAspectRatio} MP4`}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setInspectorOpen((v) => !v)}
            title="Toggle Right Inspector"
          >
            {inspectorOpen ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
          </button>
        </div>
      </div>

      {(errorMsg || bannerMsg) && (
        <div style={{ padding: "6px 14px 0" }}>
          {errorMsg && <div className="banner-error">{errorMsg}</div>}
          {bannerMsg && <div className="banner-success">{bannerMsg}</div>}
        </div>
      )}

      {/* MAIN NLE WORKSPACE BODY */}
      <div className="studio-body">
        {/* LEFT COMPACT TOOL RAIL */}
        <nav className="studio-rail" aria-label="Studio Tools">
          {railItems.map(({ id, label, Icon, tab }) => (
            <button
              key={id}
              type="button"
              aria-label={`${label} tool`}
              className={`rail-btn ${activeRail === id ? "active" : ""}`}
              onClick={() => {
                setActiveRail(id);
                setDrawerOpen(true);
                setInspectorTab(tab);
              }}
            >
              <Icon size={15} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        {/* LEFT CONTEXTUAL PANEL (Independent Scroll) */}
        {drawerOpen && (
          <aside className="studio-drawer" aria-label="Studio Contextual Panel">
            <div className="grid-2" style={{ gap: 6 }}>
              <label className="field">
                <span className="field-label">Creator</span>
                <select
                  className="select"
                  value={creatorId}
                  onChange={(e) => {
                    const cid = e.target.value;
                    setCreatorId(cid);
                    const c = creators.find((x) => x.id === cid);
                    if (c?.defaultPresetId) handleSelectPreset(c.defaultPresetId);
                  }}
                >
                  {creators.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Active Preset</span>
                <select className="select" value={presetId} onChange={(e) => handleSelectPreset(e.target.value)}>
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Source Recording & Highlights (always visible in Media/Layout, or compact header) */}
            <div className="card-elevated stack-xs">
              <div className="row-between">
                <span className="field-label">Local Recording</span>
                <label className="btn btn-sm" style={{ cursor: "pointer" }}>
                  <Upload size={12} />
                  Upload Video
                  <input
                    type="file"
                    accept=".mp4,.mkv,.mov,.ts,.webm"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadSource(f);
                    }}
                  />
                </label>
              </div>
              <select
                className="select"
                value={sourceMediaId}
                onChange={(e) => {
                  const sid = e.target.value;
                  setSourceMediaId(sid);
                  const found = mediaSources.find((s) => s.id === sid);
                  if (found?.probe?.durationSeconds) {
                    setStartSeconds(0);
                    setEndSeconds(Number(Math.min(15, found.probe.durationSeconds).toFixed(2)));
                  }
                }}
              >
                <option value="">Select uploaded recording...</option>
                {mediaSources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.displayName}
                  </option>
                ))}
              </select>
              {libraryFiles.length > 0 && (
                <select
                  className="select"
                  value=""
                  onChange={(e) => void handleRegisterLibraryFile(e.target.value)}
                >
                  <option value="">Or import from Allowed Source Folder...</option>
                  {libraryFiles.map((lf) => (
                    <option key={lf.filePath} value={lf.filePath}>
                      {lf.displayName}
                    </option>
                  ))}
                </select>
              )}
              {activeSource?.probe && (
                <div className="muted mono" style={{ fontSize: 10.5 }}>
                  {activeSource.probe.videoStreams[0]?.width}×{activeSource.probe.videoStreams[0]?.height} •{" "}
                  {activeSource.probe.videoStreams[0]?.avgFps.toFixed(0)} fps •{" "}
                  {activeSource.probe.durationSeconds.toFixed(2)}s
                </div>
              )}

              <div className="row" style={{ gap: 6 }}>
                <label className="field" style={{ flex: 1 }}>
                  <span className="muted" style={{ fontSize: 10.5 }}>Start (s)</span>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={maxDuration}
                    step="0.1"
                    value={startSeconds}
                    onChange={(e) => setStartSeconds(Math.max(0, Number(e.target.value)))}
                  />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  <span className="muted" style={{ fontSize: 10.5 }}>End (s)</span>
                  <input
                    className="input"
                    type="number"
                    min={0.1}
                    max={maxDuration}
                    step="0.1"
                    value={endSeconds}
                    onChange={(e) => setEndSeconds(Math.max(0.1, Number(e.target.value)))}
                  />
                </label>
              </div>

              {sourceMediaId && (
                <div className="stack-xs">
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ flex: 1 }}
                      disabled={detectBusy}
                      onClick={() => void runFacecamDetection(sourceMediaId, true, { refresh: false })}
                    >
                      <ScanFace size={12} />
                      {detectBusy ? "Detecting..." : "Detect Facecam"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ flex: 1 }}
                      disabled={highlightBusy}
                      onClick={() => void runHighlightSuggestions(false)}
                    >
                      <Sparkles size={12} />
                      {highlightBusy ? "Analyzing..." : "Suggest Highlights"}
                    </button>
                  </div>

                  {activeRail === "media" && (
                    <div className="row" style={{ gap: 6 }}>
                      <label className="row muted" style={{ fontSize: 10.5, gap: 4 }}>
                        Target
                        <input
                          aria-label="Highlight Target Seconds"
                          className="input"
                          type="number"
                          min={8}
                          max={120}
                          style={{ width: 46, padding: "2px 4px", fontSize: 10.5 }}
                          value={highlightTargetSec}
                          onChange={(e) => setHighlightTargetSec(Math.max(8, Number(e.target.value)))}
                        />
                        s
                      </label>
                      <label className="row muted" style={{ fontSize: 10.5, gap: 4 }}>
                        #
                        <input
                          aria-label="Highlight Count"
                          className="input"
                          type="number"
                          min={1}
                          max={10}
                          style={{ width: 40, padding: "2px 4px", fontSize: 10.5 }}
                          value={highlightCount}
                          onChange={(e) => setHighlightCount(Math.max(1, Math.min(10, Number(e.target.value))))}
                        />
                      </label>
                      <label className="row muted" style={{ fontSize: 10.5, gap: 4, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={highlightUseSpeech}
                          onChange={(e) => setHighlightUseSpeech(e.target.checked)}
                        />
                        Speech
                      </label>
                    </div>
                  )}

                  {facecamDetection && (
                    <div
                      data-testid="facecam-detection-panel"
                      className="stack-xs"
                      style={{ padding: 7, borderRadius: 6, background: "rgba(10,13,20,0.7)", border: "1px solid var(--border-strong)", fontSize: 11 }}
                    >
                      <div className="row-between">
                        <strong>
                          {facecamDetection.status === "detected"
                            ? `Detected (${facecamDetection.placement || "cam"})`
                            : facecamDetection.status === "not_detected"
                              ? "No Facecam Detected"
                              : "Facecam Uncertain"}
                        </strong>
                        <span className="muted mono">{facecamDetection.status === "not_detected" ? "No positive detection" : `${Math.round(Math.max(0, Math.min(1, facecamDetection.confidence)) * 100)}% detection confidence`}</span>
                      </div>
                      <div className="muted" style={{ fontSize: 10.5 }}>{facecamDetection.reason}</div>
                      <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
                        {facecamDetection.status === "detected" && facecamDetection.sourceBox && (
                          <>
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => applyDetectedFacecamSuggestion(false)}>
                              Apply Detected Crop
                            </button>
                            {facecamDetection.suggestedComposition.recommendedGameplaySourceBox && (
                              <button type="button" className="btn btn-sm" onClick={() => applyDetectedFacecamSuggestion(true)}>
                                Apply Cam + Exclude
                              </button>
                            )}
                          </>
                        )}
                        {facecamDetection.status === "not_detected" && (
                          <button type="button" className="btn btn-sm" onClick={() => applyDetectedFacecamSuggestion(false)}>
                            Disable Facecam
                          </button>
                        )}
                        <button type="button" className="btn btn-sm" onClick={() => setFacecamDetection(null)}>
                          Keep Manual
                        </button>
                      </div>
                    </div>
                  )}

                  {highlightResult && (
                    <div
                      data-testid="highlight-suggestions-panel"
                      className="stack-xs"
                      style={{ padding: 7, borderRadius: 6, background: "rgba(10,13,20,0.7)", border: "1px solid var(--border-strong)", fontSize: 11, maxHeight: 190, overflowY: "auto" }}
                    >
                      <div className="row-between">
                        <strong>Highlights ({highlightResult.candidates.length})</strong>
                        <span className="muted mono">{(highlightResult.analysisMs / 1000).toFixed(1)}s</span>
                      </div>
                      {highlightResult.candidates.map((cand) => (
                        <div key={cand.rank} data-testid={`highlight-candidate-${cand.rank}`} className="stack-xs" style={{ padding: 5, borderRadius: 5, background: "rgba(30,41,59,0.55)" }}>
                          <div className="row-between">
                            <span className="mono">#{cand.rank} · {cand.startSeconds.toFixed(1)}s–{cand.endSeconds.toFixed(1)}s</span>
                            <span className="muted mono">score {cand.heuristicScore.toFixed(2)}</span>
                          </div>
                          {cand.contentState && cand.contentState !== "gameplay" && (
                            <span className="badge badge-amber" data-testid={`highlight-flag-${cand.rank}`} style={{ alignSelf: "flex-start", fontSize: 9.5 }}>
                              Flag: {cand.contentState}
                            </span>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => {
                              setStartSeconds(cand.startSeconds);
                              setEndSeconds(cand.endSeconds);
                              setTitle(`Highlight #${cand.rank} (${cand.startSeconds.toFixed(0)}s)`);
                              setClipScrubSeconds(0);
                              setBannerMsg(`Loaded highlight #${cand.rank}.`);
                            }}
                          >
                            Use Range
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Caption Cues List */}
            <div className="stack-xs">
              <div className="row-between" style={{ flexWrap: "wrap", gap: 6 }}>
                <span className="field-label">Caption Cues ({captionCues.length})</span>
                <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
                  <button type="button" className="btn btn-sm" disabled={!captionCues.length} onClick={() => {
                    const error = validateCueTiming(captionCues, endSeconds - startSeconds);
                    if (error) { setBannerMsg(error); return; }
                    const stamp = (sec: number) => {
                      const ms = Math.round(sec * 1000);
                      const pair = (n: number) => String(n).padStart(2, "0");
                      return `${pair(Math.floor(ms / 3600000))}:${pair(Math.floor(ms / 60000) % 60)}:${pair(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, "0")}`;
                    };
                    const text = captionCues.map((cue, i) => `${i + 1}\n${stamp(cue.startSeconds)} --> ${stamp(cue.endSeconds)}\n${cue.text.trim()}\n`).join("\n");
                    const url = URL.createObjectURL(new Blob([text], { type: "application/x-subrip;charset=utf-8" }));
                    const link = document.createElement("a");
                    link.href = url; link.download = "captions.srt"; link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}>Export SRT</button>
                  {sourceMediaId && (
                    <button type="button" className="btn btn-sm" disabled={asrBusy} onClick={() => void handleGenerateCaptions()}>
                      <Type size={11} />
                      {asrBusy ? "Transcribing..." : "Auto Captions"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const nextIdx = captionCues.length;
                      setCaptionCues((prev) => [
                        ...prev,
                        {
                          startSeconds: 0,
                          endSeconds: Math.max(0.5, Number((endSeconds - startSeconds).toFixed(1))),
                          text: "New Caption Line",
                        },
                      ]);
                      setSelectedCue(nextIdx);
                      setInspectorTab("captions");
                    }}
                  >
                    <Plus size={11} />
                    Cue
                  </button>
                </div>
              </div>

              {transcriptMeta && (
                <div data-testid="transcript-summary" className="muted" style={{ fontSize: 10.5, padding: "4px 6px", borderRadius: 5, background: "rgba(15,23,42,0.55)" }}>
                  {transcriptMeta.displayLanguage} • {transcriptMeta.modelName} ({transcriptMeta.backendUsed}) •{" "}
                  {transcriptMeta.words.length} words
                  {transcriptMeta.noSpeechReason ? ` • ${transcriptMeta.noSpeechReason}` : ""}
                </div>
              )}

              {captionCues.map((cue, idx) => {
                const tokens = cue.text.trim().split(/\s+/).filter(Boolean);
                const emphSet = new Set(cue.emphasisWords ?? []);
                return (
                  <div
                    key={idx}
                    className="card-elevated stack-xs"
                    style={{
                      padding: 7,
                      borderColor: selectedCue === idx ? "var(--accent)" : undefined,
                    }}
                    onClick={() => setSelectedCue(idx)}
                  >
                    <div className="row" style={{ gap: 4 }}>
                      <input
                        className="input"
                        id={`caption-cue-${idx}`}
                        aria-label={`Caption ${idx + 1} text`}
                        value={cue.text}
                        onChange={(e) =>
                          setCaptionCues((prev) =>
                            prev.map((c, i) => (i === idx ? editCueText(c, e.target.value) : c)),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Split cue in half"
                        disabled={tokens.length < 2 || cue.endSeconds - cue.startSeconds < 0.25}
                        onClick={() =>
                          setCaptionCues((prev) => {
                            const target = prev[idx];
                            if (!target) return prev;
                            const words = target.text.trim().split(/\s+/).filter(Boolean);
                            const mid = Math.max(1, Math.floor(words.length / 2));
                            const timed = alignTimedWords(target);
                            const leftEnd = timed.slice(0, mid).filter(Boolean).at(-1)?.endSeconds;
                            const rightStart = timed.slice(mid).find(Boolean)?.startSeconds;
                            const midTime = rightStart ?? leftEnd ?? (target.startSeconds + target.endSeconds) / 2;
                            if (
                              midTime <= target.startSeconds ||
                              midTime >= target.endSeconds ||
                              (leftEnd !== undefined && leftEnd > midTime)
                            ) {
                              return prev;
                            }
                            const first = { ...editCueText(target, words.slice(0, mid).join(" ")), endSeconds: midTime };
                            const second = {
                              ...target,
                              startSeconds: midTime,
                              text: words.slice(mid).join(" "),
                              words: timed.slice(mid).flatMap((word) => (word ? [word] : [])),
                              emphasisWords: target.emphasisWords?.filter((i) => i >= mid).map((i) => i - mid),
                            };
                            return [...prev.slice(0, idx), first, second, ...prev.slice(idx + 1)];
                          })
                        }
                      >
                        Split
                      </button>
                      {idx < captionCues.length - 1 && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          title="Merge with next cue"
                          onClick={() =>
                            setCaptionCues((prev) => {
                              const cur = prev[idx];
                              const nxt = prev[idx + 1];
                              if (!cur || !nxt) return prev;
                              const merged = {
                                ...cur,
                                endSeconds: Math.max(cur.endSeconds, nxt.endSeconds),
                                text: `${cur.text.trim()} ${nxt.text.trim()}`.trim(),
                                words: [...(cur.words ?? []), ...(nxt.words ?? [])],
                                emphasisWords: [
                                  ...(cur.emphasisWords ?? []),
                                  ...(nxt.emphasisWords ?? []).map((i) => i + cueTokens(cur.text).length),
                                ],
                              };
                              return [...prev.slice(0, idx), merged, ...prev.slice(idx + 2)];
                            })
                          }
                        >
                          Merge
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => {
                          setCaptionCues((prev) => prev.filter((_, i) => i !== idx));
                          if (selectedCue === idx) setSelectedCue(null);
                        }}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                    <div className="row" style={{ gap: 4 }}>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        step="0.1"
                        style={{ padding: "3px 5px", fontSize: 11 }}
                        value={cue.startSeconds}
                        onChange={(e) =>
                          setCaptionCues((prev) =>
                            prev.map((c, i) => (i === idx ? rebaseCueTiming(c, Number(e.target.value), c.endSeconds) : c)),
                          )
                        }
                      />
                      <input
                        className="input"
                        type="number"
                        min={0.1}
                        step="0.1"
                        style={{ padding: "3px 5px", fontSize: 11 }}
                        value={cue.endSeconds}
                        onChange={(e) =>
                          setCaptionCues((prev) =>
                            prev.map((c, i) => (i === idx ? rebaseCueTiming(c, c.startSeconds, Number(e.target.value)) : c)),
                          )
                        }
                      />
                      <select
                        className="select"
                        aria-label={`Cue ${idx + 1} Preset Override`}
                        style={{ fontSize: 10.5, padding: "3px 5px" }}
                        value={cue.presetId ?? ""}
                        onChange={(e) =>
                          setCaptionCues((prev) =>
                            prev.map((c, i) => (i === idx ? { ...c, presetId: e.target.value || null } : c)),
                          )
                        }
                      >
                        <option value="">Global Style</option>
                        {CAPTION_PRESET_LIBRARY.filter((p) => p.group === "pro").map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {tokens.length > 0 && (
                      <div className="row" style={{ flexWrap: "wrap", gap: 3 }}>
                        <span className="muted" style={{ fontSize: 10 }}>Words:</span>
                        {tokens.map((tok, wi) => {
                          const active = emphSet.has(wi);
                          return (
                            <button
                              key={`${wi}-${tok}`}
                              type="button"
                              className={`btn btn-sm ${active ? "btn-primary" : ""}`}
                              style={{ padding: "1px 5px", fontSize: 10 }}
                              onClick={() => {
                                setSelectedCue(idx);
                                setSelectedWordIndex(wi);
                                setInspectorTab("captions");
                                setCaptionCues((prev) =>
                                  prev.map((c, i) => {
                                    if (i !== idx) return c;
                                    const next = new Set(c.emphasisWords ?? []);
                                    if (next.has(wi)) next.delete(wi);
                                    else next.add(wi);
                                    return { ...c, emphasisWords: Array.from(next).sort((a, b) => a - b) };
                                  }),
                                );
                              }}
                            >
                              {tok}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        {/* CENTER VIDEO PREVIEW STAGE */}
        <main className="studio-center">
          <div className="row-between" style={{ width: "100%", maxWidth: 660, flexWrap: "wrap", gap: 6 }}>
            <div className="tabs" style={{ flex: 1, minWidth: 0 }}>
              <button
                type="button"
                className={`tab-btn ${stageMode === "edit" ? "active" : ""}`}
                onClick={() => setStageMode("edit")}
              >
                <Film size={11} style={{ marginRight: 4 }} />
                Edit {workingPreset.outputAspectRatio} Canvas
              </button>
              <button
                type="button"
                className={`tab-btn ${stageMode === "exact" ? "active" : ""}`}
                disabled={!sourceMediaId || exactFrameBusy}
                onClick={() => void handleFetchExactFrame()}
              >
                <Camera size={11} style={{ marginRight: 4 }} />
                {exactFrameBusy ? "Rendering Frame..." : "Exact Engine Frame"}
              </button>
              <button
                type="button"
                className={`tab-btn ${stageMode === "crop" ? "active" : ""}`}
                disabled={!workingPreset.facecam.enabled}
                onClick={() => setStageMode("crop")}
              >
                <Crop size={11} style={{ marginRight: 4 }} />
                Source Crop
              </button>
              <button
                type="button"
                className={`tab-btn ${stageMode === "preview" ? "active" : ""}`}
                disabled={!renderedVideoUrl}
                onClick={() => setStageMode("preview")}
              >
                <Eye size={11} style={{ marginRight: 4 }} />
                MP4 Preview
              </button>
            </div>

            <div className="row" style={{ gap: 6 }}>
              {stageMode === "edit" && (
                <>
                  <label className="row muted" style={{ fontSize: 11, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={showSafeAreas}
                      onChange={(e) => setShowSafeAreas(e.target.checked)}
                    />
                    Safe Areas
                  </label>
                  <select
                    aria-label="Preview Safe Platform"
                    className="select"
                    style={{ width: 122, padding: "2px 4px", fontSize: 10.5 }}
                    value={workingPreset.outputAspectRatio === "1:1" ? "generic-1x1" : qcProfile}
                    onChange={(e) => {
                      setQcProfile(e.target.value as PlatformSafeProfile);
                      setShowSafeAreas(true);
                    }}
                  >
                    <option value="generic-1x1">Generic 1:1</option>
                    <option value="generic-9x16">Generic 9:16</option>
                    <option value="youtube-shorts">YT Shorts</option>
                    <option value="tiktok">TikTok</option>
                    <option value="instagram-reels">IG Reels</option>
                    <option value="facebook-reels">FB Reels</option>
                    <option value="universal-9x16">Universal</option>
                  </select>
                </>
              )}
              <label className="row muted" style={{ fontSize: 11, gap: 4 }}>
                <ZoomIn size={12} />
                <select
                  aria-label="Preview Zoom"
                  className="select"
                  style={{ width: 68, padding: "2px 4px", fontSize: 11 }}
                  value={previewZoom}
                  onChange={(e) => setPreviewZoom(Number(e.target.value))}
                >
                  <option value={0.85}>85%</option>
                  <option value={1}>100%</option>
                  <option value={1.15}>115%</option>
                </select>
              </label>
            </div>
          </div>

          <div className="row" style={{ gap: 8 }}>
            <span className={`badge ${stageMode === "exact" || stageMode === "preview" ? "badge-success" : "badge-info"}`}>
              {stageMode === "preview"
                ? "Rendered Production MP4"
                : stageMode === "exact"
                  ? `Exact Python Engine Frame (${workingPreset.outputResolution.width}×${workingPreset.outputResolution.height})`
                  : editPlan && simulateEditPlan
                    ? "Fast Preview · Simulated EditPlan Cuts/Speed (Approximate CSS)"
                    : "Fast Preview · Approximate CSS & Source Timing"}
            </span>
          </div>

          {stageMode === "preview" && renderedVideoUrl ? (
            <div className="stack" style={{ alignItems: "center", width: "100%" }}>
              <video
                data-testid="rendered-mp4-player"
                src={renderedVideoUrl}
                controls
                playsInline
                style={{
                  width: "100%",
                  maxWidth: 320,
                  aspectRatio: `${workingPreset.outputResolution.width} / ${workingPreset.outputResolution.height}`,
                  borderRadius: 12,
                  background: "#000",
                  border: "1px solid var(--border-strong)",
                }}
              />
              {activeJob?.verification && (
                <div className="muted mono" style={{ fontSize: 11 }}>
                  Verified: {activeJob.verification.width}×{activeJob.verification.height} •{" "}
                  {activeJob.verification.codecName} •{" "}
                  {activeJob.verification.durationSeconds.toFixed(2)}s • {activeJob.encoderUsed}
                </div>
              )}
            </div>
          ) : stageMode === "crop" && workingPreset.facecam.enabled ? (
            <SourceCropEditor
              preset={workingPreset}
              sourceStreamUrl={sourceStreamUrl}
              sourceDimensions={sourceDimensions}
              previewTimeSeconds={startSeconds}
              onChangePreset={setWorkingPreset}
              onBackToVerticalCanvas={() => setStageMode("edit")}
            />
          ) : (
            <VerticalCanvasPreview
              preset={workingPreset}
              sourceStreamUrl={sourceStreamUrl}
              sourceDimensions={sourceDimensions}
              logoPreviewUrl={activeCreator?.logoUrl ?? null}
              previewTimeSeconds={startSeconds + clipScrubSeconds}
              clipTimeSeconds={clipScrubSeconds}
              playing={playing}
              clipStart={startSeconds}
              clipEnd={endSeconds}
              onPlaybackTime={setClipScrubSeconds}
              onPlaybackStop={() => setPlaying(false)}
              captionCues={captionCues}
              editPlan={editPlan}
              simulateEditPlan={simulateEditPlan}
              exactFrameUrl={stageMode === "exact" ? exactFrameUrl : null}
              previewZoom={previewZoom}
              selectedWordIndex={selectedWordIndex}
              selectedZoomIndex={selectedZoomIndex}
              onSelectWord={(wi) => {
                setSelectedWordIndex(wi);
                setInspectorTab("captions");
              }}
              onChangeZoomAnchor={(idx, ax, ay) => {
                if (!editPlan) return;
                const next = {
                  ...editPlan,
                  zoomEvents: editPlan.zoomEvents.map((z, i) =>
                    i === idx ? { ...z, anchorX: ax, anchorY: ay } : z,
                  ),
                };
                setEditPlan(next);
              }}
              showSafeAreas={showSafeAreas}
              platformSafeProfile={workingPreset.outputAspectRatio === "1:1" ? "generic-1x1" : qcProfile}
              selectedOverlay={selectedOverlay}
              onSelectOverlay={(layer) => {
                setSelectedOverlay(layer);
                if (layer === "facecam" || layer === "gameplay") setInspectorTab("layout");
                if (layer === "captions") setInspectorTab("captions");
                if (layer === "logo" || layer === "credit") setInspectorTab("branding");
              }}
              onChangePreset={setWorkingPreset}
              onDetectedSourceDimensions={setDetectedSourceDims}
            />
          )}
        </main>

        {/* RIGHT INSPECTOR (Independent Scroll) */}
        {inspectorOpen && (
          <aside className="studio-inspector" aria-label="Property Inspector">
            <div className="tabs">
              <button
                type="button"
                className={`tab-btn ${inspectorTab === "layout" ? "active" : ""}`}
                onClick={() => setInspectorTab("layout")}
              >
                Layout &amp; Cam
              </button>
              <button
                type="button"
                className={`tab-btn ${inspectorTab === "captions" ? "active" : ""}`}
                onClick={() => setInspectorTab("captions")}
              >
                Captions
              </button>
              <button
                type="button"
                className={`tab-btn ${inspectorTab === "branding" ? "active" : ""}`}
                onClick={() => setInspectorTab("branding")}
              >
                Branding
              </button>
              <button
                type="button"
                className={`tab-btn ${inspectorTab === "director" ? "active" : ""}`}
                onClick={() => setInspectorTab("director")}
              >
                Director &amp; QC
              </button>
              <button
                type="button"
                className={`tab-btn ${inspectorTab === "review" ? "active" : ""}`}
                onClick={() => setInspectorTab("review")}
              >
                Render
              </button>
            </div>

            {inspectorTab === "layout" && (
              <div className="stack">
                <label className="field">
                  <span className="field-label">Output Format</span>
                  <select
                    aria-label="Output Format"
                    className="select"
                    value={workingPreset.outputAspectRatio}
                    onChange={(e) => {
                      const nextAspect = e.target.value as "9:16" | "1:1";
                      setWorkingPreset((p) => adaptPresetForAspect(p, nextAspect));
                      setBannerMsg(`Adapted layout natively for ${nextAspect} (${nextAspect === "1:1" ? "1080×1080" : "1080×1920"}).`);
                    }}
                  >
                    <option value="9:16">9:16 Vertical (1080×1920)</option>
                    <option value="1:1">1:1 Square (1080×1080)</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Gameplay Framing</span>
                  <select
                    className="select"
                    value={workingPreset.gameplay.fitMode}
                    onChange={(e) =>
                      setWorkingPreset((p) => ({
                        ...p,
                        gameplay: {
                          ...p.gameplay,
                          fitMode: e.target.value as CreatorPreset["gameplay"]["fitMode"],
                          contentFit: e.target.value === "fill-crop" ? "cover" : "contain",
                        },
                      }))
                    }
                  >
                    <option value="fill-crop">Full-Screen {workingPreset.outputAspectRatio} Fill</option>
                    <option value="blurred-gameplay">Fit Gameplay + Blurred Backdrop</option>
                    <option value="solid-color">Cinema Letterbox (Solid Background)</option>
                  </select>
                </label>

                <div className="card-elevated stack-xs">
                  <div className="row-between">
                    <span className="field-label">Gameplay Region &amp; Zoom</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setWorkingPreset((p) => {
                          const cur = p.gameplay.targetBox ?? { x: 0, y: 0.23, width: 1.0, height: 0.54 };
                          return {
                            ...p,
                            gameplay: {
                              ...p.gameplay,
                              targetBox: {
                                ...cur,
                                x: Number(((1 - cur.width) / 2).toFixed(4)),
                                y: Number(((1 - cur.height) / 2).toFixed(4)),
                              },
                            },
                          };
                        })
                      }
                    >
                      Center Box
                    </button>
                  </div>
                  <div className="row">
                    <label className="field" style={{ flex: 1, minWidth: 0 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>
                        Zoom ({(workingPreset.gameplay.zoom ?? 1.0).toFixed(2)}×)
                      </span>
                      <input
                        aria-label="Gameplay Zoom"
                        type="range"
                        style={{ width: "100%" }}
                        min={1}
                        max={2.5}
                        step={0.05}
                        value={workingPreset.gameplay.zoom ?? 1.0}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            gameplay: { ...p.gameplay, zoom: Number(e.target.value) },
                          }))
                        }
                      />
                    </label>
                    <label className="field" style={{ flex: 1, minWidth: 0 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>
                        Height ({Math.round((workingPreset.gameplay.targetBox?.height ?? 1.0) * 100)}%)
                      </span>
                      <input
                        aria-label="Gameplay Region Height"
                        type="range"
                        style={{ width: "100%" }}
                        min={0.25}
                        max={1.0}
                        step={0.01}
                        value={workingPreset.gameplay.targetBox?.height ?? 1.0}
                        onChange={(e) => {
                          const h = Number(e.target.value);
                          setWorkingPreset((p) => {
                            const cur = p.gameplay.targetBox ?? { x: 0, y: 0, width: 1.0, height: 1.0 };
                            const y = h >= 0.99 ? 0 : Math.min(cur.y, 1 - h);
                            return {
                              ...p,
                              gameplay: { ...p.gameplay, targetBox: { ...cur, height: h, y: Number(y.toFixed(4)) } },
                            };
                          });
                        }}
                      />
                    </label>
                  </div>
                  <div className="row">
                    <label className="field" style={{ flex: 1 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>Bg Color</span>
                      <input
                        className="input"
                        type="color"
                        style={{ height: 28, padding: 2 }}
                        value={workingPreset.gameplay.backgroundColor}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            gameplay: { ...p.gameplay, backgroundColor: e.target.value as HexColor },
                          }))
                        }
                      />
                    </label>
                    <label className="field" style={{ flex: 1.4 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>
                        Blur ({Math.round(workingPreset.gameplay.blurSigma)})
                      </span>
                      <input
                        type="range"
                        min={2}
                        max={60}
                        value={workingPreset.gameplay.blurSigma}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            gameplay: { ...p.gameplay, blurSigma: Number(e.target.value) },
                          }))
                        }
                      />
                    </label>
                  </div>
                </div>

                {workingPreset.facecam.enabled && (
                  <label className="field">
                    <span className="field-label">Gameplay Source Region</span>
                    <select
                      className="select"
                      aria-label="Gameplay Source Region"
                      value={
                        !workingPreset.gameplay.sourceBox
                          ? "full"
                          : workingPreset.gameplay.sourceBox.x > 0 &&
                              workingPreset.gameplay.sourceBox.x + workingPreset.gameplay.sourceBox.width < 0.98
                            ? "exclude-cam-centered"
                            : "exclude-cam-wide"
                      }
                      onChange={(e) => {
                        const mode = e.target.value;
                        setWorkingPreset((p) => {
                          if (mode === "full") return { ...p, gameplay: { ...p.gameplay, sourceBox: null } };
                          const cam = p.facecam.sourceBox ?? { x: 0.72, y: 0.04, width: 0.24, height: 0.24 };
                          const pad = 0.005;
                          let box = null;
                          if (cam.x + cam.width < 0.45) {
                            const leftEdge = Math.min(0.42, cam.x + cam.width + pad);
                            box =
                              mode === "exclude-cam-centered"
                                ? { x: Number(leftEdge.toFixed(4)), y: 0, width: Number((1 - 2 * leftEdge).toFixed(4)), height: 1 }
                                : { x: Number(leftEdge.toFixed(4)), y: 0, width: Number((1 - leftEdge).toFixed(4)), height: 1 };
                          } else if (cam.x > 0.55) {
                            const rightMargin = Math.min(0.42, 1 - cam.x + pad);
                            box =
                              mode === "exclude-cam-centered"
                                ? { x: Number(rightMargin.toFixed(4)), y: 0, width: Number((1 - 2 * rightMargin).toFixed(4)), height: 1 }
                                : { x: 0, y: 0, width: Number((1 - rightMargin).toFixed(4)), height: 1 };
                          } else {
                            const topEdge = Math.min(0.45, cam.y + cam.height + pad);
                            box = { x: 0, y: Number(topEdge.toFixed(4)), width: 1, height: Number((1 - topEdge).toFixed(4)) };
                          }
                          return { ...p, gameplay: { ...p.gameplay, sourceBox: box } };
                        });
                      }}
                    >
                      <option value="full">Full Source Frame</option>
                      <option value="exclude-cam-centered">Exclude Embedded Facecam (Centered)</option>
                      <option value="exclude-cam-wide">Exclude Embedded Facecam (Wide)</option>
                    </select>
                  </label>
                )}

                <label className="row" style={{ cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={workingPreset.facecam.enabled}
                    onChange={(e) =>
                      setWorkingPreset((p) => ({
                        ...p,
                        facecam: { ...p.facecam, enabled: e.target.checked },
                      }))
                    }
                  />
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Floating Facecam Window</span>
                </label>

                {workingPreset.facecam.enabled && (
                  <div className="card-elevated stack-xs">
                    <div className="row">
                      <label className="field" style={{ flex: 1 }}>
                        <span className="muted" style={{ fontSize: 10.5 }}>Aspect Ratio</span>
                        <select
                          className="select"
                          value={workingPreset.facecam.aspectRatio}
                          onChange={(e) =>
                            setWorkingPreset((p) => ({
                              ...p,
                              facecam: {
                                ...p.facecam,
                                aspectRatio: e.target.value as CreatorPreset["facecam"]["aspectRatio"],
                              },
                            }))
                          }
                        >
                          <option value="16:9">16:9</option>
                          <option value="4:3">4:3</option>
                          <option value="1:1">1:1</option>
                          <option value="source">Source</option>
                          <option value="custom">Custom</option>
                        </select>
                      </label>
                      <label className="field" style={{ flex: 1 }}>
                        <span className="muted" style={{ fontSize: 10.5 }}>Fit Policy</span>
                        <select
                          className="select"
                          aria-label="Facecam Fit Policy"
                          value={workingPreset.facecam.contentFit ?? "cover"}
                          onChange={(e) =>
                            setWorkingPreset((p) => ({
                              ...p,
                              facecam: { ...p.facecam, contentFit: e.target.value as "cover" | "contain" },
                            }))
                          }
                        >
                          <option value="cover">Cover</option>
                          <option value="contain">Contain</option>
                        </select>
                      </label>
                    </div>
                    <div className="row">
                      <label className="field" style={{ flex: 1 }}>
                        <span className="muted" style={{ fontSize: 10.5 }}>Border</span>
                        <input
                          className="input"
                          type="color"
                          style={{ height: 28, padding: 2 }}
                          value={workingPreset.facecam.borderColor}
                          onChange={(e) =>
                            setWorkingPreset((p) => ({
                              ...p,
                              facecam: { ...p.facecam, borderColor: e.target.value as HexColor },
                            }))
                          }
                        />
                      </label>
                      <label className="field" style={{ flex: 1 }}>
                        <span className="muted" style={{ fontSize: 10.5 }}>Width (px)</span>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          max={32}
                          value={workingPreset.facecam.borderWidthPx}
                          onChange={(e) =>
                            setWorkingPreset((p) => ({
                              ...p,
                              facecam: { ...p.facecam, borderWidthPx: Number(e.target.value) },
                            }))
                          }
                        />
                      </label>
                      <label className="field" style={{ flex: 1 }}>
                        <span className="muted" style={{ fontSize: 10.5 }}>Radius</span>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          max={120}
                          value={workingPreset.facecam.borderRadiusPx}
                          onChange={(e) =>
                            setWorkingPreset((p) => ({
                              ...p,
                              facecam: { ...p.facecam, borderRadiusPx: Number(e.target.value) },
                            }))
                          }
                        />
                      </label>
                    </div>
                    <button type="button" className="btn btn-sm" onClick={() => setStageMode("crop")}>
                      <Crop size={12} />
                      Crop Facecam Visually
                    </button>
                  </div>
                )}
              </div>
            )}

            {inspectorTab === "captions" && (
              <div className="stack">
                <form className="field" onSubmit={event => {
                  event.preventDefault();
                  const command = editInstruction.trim();
                  const color = /^(?:change|set) caption colou?r to (#[a-f0-9]{6})$/i.exec(command);
                  const name = /^(?:change|set) caption (?:preset|style) to (.+)$/i.exec(command)?.[1];
                  const preset = CAPTION_PRESET_LIBRARY.find(item => name && [item.id, item.label].some(value => value.toLowerCase() === name.toLowerCase()));
                  if (!color && !preset) {
                    setBannerMsg("Use “Set caption color to #FFFFFF” or “Set caption preset to Editorial Clean White”.");
                    return;
                  }
                  setWorkingPreset(current => ({ ...current, captions: preset
                    ? applyCaptionPresetPatch(current.captions, preset.id)
                    : { ...current.captions, primaryColor: color![1].toUpperCase() as `#${string}` } }));
                  setBannerMsg("Caption edit applied. Use Undo to restore the previous style.");
                }}>
                  <label className="field-label" htmlFor="caption-instruction">Caption edit instruction</label>
                  <div className="row">
                    <input id="caption-instruction" className="input" value={editInstruction} onChange={event => setEditInstruction(event.target.value)} placeholder="Set caption preset to Editorial Clean White" />
                    <button type="submit" className="btn btn-sm" disabled={!editInstruction.trim()}>Apply edit</button>
                  </div>
                </form>                <label className="row" style={{ cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={workingPreset.captions.enabled}
                    onChange={(e) =>
                      setWorkingPreset((p) => ({
                        ...p,
                        captions: { ...p.captions, enabled: e.target.checked },
                      }))
                    }
                  />
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Burn Captions (Hybrid ASS / RGBA)</span>
                </label>

                <label className="field">
                  <span className="field-label">Caption preset library</span>
                  <select
                    className="select"
                    aria-label="Caption Preset"
                    value={workingPreset.captions.presetId ?? workingPreset.captions.animationStyle}
                    onChange={(e) =>
                      setWorkingPreset((p) => ({
                        ...p,
                        captions: applyCaptionPresetPatch(p.captions, e.target.value),
                      }))
                    }
                  >
                    <optgroup label="Professional styles">
                      {CAPTION_PRESET_LIBRARY.filter((c) => c.group === "pro").map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Core styles">
                      {CAPTION_PRESET_LIBRARY.filter((c) => c.group === "core").map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>

                <div className="row">
                  <label className="field" style={{ flex: 1 }}>
                    <span className="muted" style={{ fontSize: 10.5 }}>Font Family</span>
                    <select
                      className="select"
                      value={workingPreset.captions.fontName}
                      onChange={(e) =>
                        setWorkingPreset((p) => ({
                          ...p,
                          captions: { ...p.captions, fontName: e.target.value },
                        }))
                      }
                    >
                      <option value="Segoe UI Black">Segoe UI Black</option>
                      <option value="Arial Black">Arial Black</option>
                      <option value="Bahnschrift">Bahnschrift</option>
                      <option value="Impact">Impact</option>
                      <option value="Segoe UI">Segoe UI</option>
                      <option value="Arial">Arial</option>
                      <option value="Trebuchet MS">Trebuchet MS</option>
                      <option value="Georgia">Georgia</option>
                      <option value="Verdana">Verdana</option>
                    </select>
                  </label>
                  <label className="field" style={{ flex: 0.6 }}>
                    <span className="muted" style={{ fontSize: 10.5 }}>Size</span>
                    <input
                      className="input"
                      type="number"
                      min={16}
                      max={160}
                      value={workingPreset.captions.fontSizePx}
                      onChange={(e) =>
                        setWorkingPreset((p) => ({
                          ...p,
                          captions: { ...p.captions, fontSizePx: Number(e.target.value) },
                        }))
                      }
                    />
                  </label>
                  <label className="field" style={{ flex: 0.8 }}>
                    <span className="muted" style={{ fontSize: 10.5 }}>Caption Style</span>
                    <select
                      className="select"
                      aria-label="Caption Style"
                      value={workingPreset.captions.animationStyle}
                      onChange={(e) =>
                        setWorkingPreset((p) => ({
                          ...p,
                          captions: applyCaptionPresetPatch(p.captions, e.target.value),
                        }))
                      }
                    >
                      <option value="clean">Clean White</option>
                      <option value="keyword-emphasis">Keyword Emphasis</option>
                      <option value="active-word">Active Word</option>
                      <option value="bold-editorial">Bold Editorial</option>
                      <option value="soft-background">Soft Background</option>
                      <option value="minimal-subtitle">Minimal Subtitle</option>
                      <option value="karaoke">Karaoke Fill</option>
                      <option value="fade">Smooth Fade</option>
                      <option value="slide">Slide Up</option>
                      <option value="bounce">Spring Bounce</option>
                      <option value="underline">Underline</option>
                    </select>
                  </label>
                </div>

                {/* Layout-Relative Caption Region Anchor */}
                <div className="card-elevated stack-xs">
                  <span className="field-label">Persistent Layout Anchor</span>
                  <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
                    {(
                      [
                        ["canvas", "Entire Canvas"],
                        ["gameplay", "Gameplay Region"],
                        ["lower-matte", "Lower Matte"],
                        ["safe-area", "Safe Visual"],
                      ] as const
                    ).map(([anchorId, label]) => (
                      <button
                        key={anchorId}
                        type="button"
                        className={`btn btn-sm ${(workingPreset.captions.regionAnchor ?? "canvas") === anchorId ? "btn-primary" : ""}`}
                        onClick={() => applyRegionAnchor(anchorId)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="row">
                    <label className="field" style={{ flex: 1 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>
                        Pos X ({Math.round((workingPreset.captions.positionXNorm ?? 0.5) * 100)}%)
                      </span>
                      <input
                        type="range"
                        min={0.15}
                        max={0.85}
                        step={0.01}
                        value={workingPreset.captions.positionXNorm ?? 0.5}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            captions: { ...p.captions, positionXNorm: Number(e.target.value) },
                          }))
                        }
                      />
                    </label>
                    <label className="field" style={{ flex: 1 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>
                        Pos Y ({Math.round(workingPreset.captions.verticalPosNorm * 100)}%)
                      </span>
                      <input
                        type="range"
                        min={0.1}
                        max={0.9}
                        step={0.01}
                        value={workingPreset.captions.verticalPosNorm}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            captions: {
                              ...p.captions,
                              regionAnchor: "canvas",
                              verticalPosNorm: Number(e.target.value),
                            },
                          }))
                        }
                      />
                    </label>
                  </div>
                </div>

                {/* Selected Cue & Per-Word Styling / Keyframes Inspector */}
                {activeCueObj && selectedCue !== null && (
                  <WordStyleInspector
                    cue={activeCueObj}
                    cueIndex={selectedCue}
                    totalCues={captionCues.length}
                    clipDuration={clipDuration}
                    selectedWordIndex={selectedWordIndex}
                    onSelectWord={setSelectedWordIndex}
                    onUpdateCue={(updated) =>
                      setCaptionCues((prev) => prev.map((c, i) => (i === selectedCue ? updated : c)))
                    }
                    onError={setErrorMsg}
                  />
                )}

                <div className="row">
                  <label className="field" style={{ flex: 1 }}>
                    <span className="muted" style={{ fontSize: 10.5 }}>Primary</span>
                    <input
                      className="input"
                      type="color"
                      style={{ height: 28, padding: 2 }}
                      value={workingPreset.captions.primaryColor}
                      onChange={(e) =>
                        setWorkingPreset((p) => ({
                          ...p,
                          captions: { ...p.captions, primaryColor: e.target.value as HexColor },
                        }))
                      }
                    />
                  </label>
                  <label className="field" style={{ flex: 1 }}>
                    <span className="muted" style={{ fontSize: 10.5 }}>Highlight</span>
                    <input
                      className="input"
                      type="color"
                      style={{ height: 28, padding: 2 }}
                      value={workingPreset.captions.highlightColor}
                      onChange={(e) =>
                        setWorkingPreset((p) => ({
                          ...p,
                          captions: { ...p.captions, highlightColor: e.target.value as HexColor },
                        }))
                      }
                    />
                  </label>
                  <label className="field" style={{ flex: 1 }}>
                    <span className="muted" style={{ fontSize: 10.5 }}>Outline</span>
                    <input
                      className="input"
                      type="color"
                      style={{ height: 28, padding: 2 }}
                      value={workingPreset.captions.outlineColor}
                      onChange={(e) =>
                        setWorkingPreset((p) => ({
                          ...p,
                          captions: { ...p.captions, outlineColor: e.target.value as HexColor },
                        }))
                      }
                    />
                  </label>
                </div>

                <div className="card-elevated stack-xs">
                  <div className="row" style={{ gap: 8 }}>
                    <label className="row" style={{ cursor: "pointer", fontSize: 11.5 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(workingPreset.captions.glow?.enabled)}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            captions: {
                              ...p.captions,
                              glow: {
                                color: p.captions.glow?.color ?? "#A855F7",
                                radiusPx: p.captions.glow?.radiusPx ?? 10,
                                intensity: p.captions.glow?.intensity ?? 0.7,
                                falloff: p.captions.glow?.falloff ?? "smooth",
                                bloomLayers: p.captions.glow?.bloomLayers ?? 2,
                                innerGlow: p.captions.glow?.innerGlow ?? false,
                                enabled: e.target.checked,
                              },
                            },
                          }))
                        }
                      />
                      Glow
                    </label>
                    <label className="row" style={{ cursor: "pointer", fontSize: 11.5 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(workingPreset.captions.gradient?.enabled)}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            captions: {
                              ...p.captions,
                              gradient: {
                                startColor: p.captions.gradient?.startColor ?? "#38BDF8",
                                endColor: p.captions.gradient?.endColor ?? "#F472B6",
                                angleDeg: p.captions.gradient?.angleDeg ?? 45,
                                enabled: e.target.checked,
                              },
                            },
                          }))
                        }
                      />
                      Gradient
                    </label>
                    <label className="row" style={{ cursor: "pointer", fontSize: 11.5 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(workingPreset.captions.underline?.enabled)}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            captions: {
                              ...p.captions,
                              underline: {
                                animated: p.captions.underline?.animated ?? true,
                                color: p.captions.underline?.color ?? "#38BDF8",
                                thicknessPx: p.captions.underline?.thicknessPx ?? 5,
                                enabled: e.target.checked,
                              },
                            },
                          }))
                        }
                      />
                      Underline
                    </label>
                  </div>
                  <div className="row">
                    <select
                      className="select"
                      value={asrModel}
                      onChange={(e) => setAsrModel(e.target.value as "tiny" | "base" | "small" | "medium")}
                    >
                      <option value="tiny">Whisper Tiny</option>
                      <option value="base">Whisper Base</option>
                      <option value="small">Whisper Small</option>
                      <option value="medium">Whisper Medium (cached)</option>
                    </select>
                    <select
                      className="select"
                      value={asrLang}
                      onChange={(e) => setAsrLang(e.target.value as "auto" | "en" | "hi" | "translate-en")}
                    >
                      <option value="auto">Auto Lang</option>
                      <option value="en">English</option>
                      <option value="hi">Hindi / mixed</option>
                      <option value="translate-en">Translate to English (review)</option>
                    </select>
                    <label className="row" style={{ fontSize: 11, whiteSpace: "nowrap" }}>
                      <input
                        type="checkbox"
                        checked={asrHinglish}
                        onChange={(e) => setAsrHinglish(e.target.checked)}
                      />
                      Hinglish
                    </label>
                  </div>
                </div>
              </div>
            )}

            {inspectorTab === "branding" && (
              <div className="stack">
                <label className="row" style={{ cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={workingPreset.logo.enabled}
                    onChange={(e) =>
                      setWorkingPreset((p) => ({
                        ...p,
                        logo: { ...p.logo, enabled: e.target.checked },
                      }))
                    }
                  />
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Creator Logo Overlay</span>
                </label>
                {workingPreset.logo.enabled && (
                  <div className="row">
                    <label className="field" style={{ flex: 1 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>Size</span>
                      <input
                        type="range"
                        min={0.06}
                        max={0.35}
                        step={0.01}
                        value={workingPreset.logo.widthNorm}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            logo: { ...p.logo, widthNorm: Number(e.target.value) },
                          }))
                        }
                      />
                    </label>
                    <label className="field" style={{ flex: 1 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>Opacity</span>
                      <input
                        type="range"
                        min={0.15}
                        max={1}
                        step={0.05}
                        value={workingPreset.logo.opacity}
                        onChange={(e) =>
                          setWorkingPreset((p) => ({
                            ...p,
                            logo: { ...p.logo, opacity: Number(e.target.value) },
                          }))
                        }
                      />
                    </label>
                  </div>
                )}

                <label className="row" style={{ cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={workingPreset.creditPanel.enabled}
                    onChange={(e) =>
                      setWorkingPreset((p) => ({
                        ...p,
                        creditPanel: {
                          ...p.creditPanel,
                          enabled: e.target.checked,
                          text:
                            p.creditPanel.text === "@CreatorHandle" && activeCreator
                              ? activeCreator.branding.creditText || activeCreator.handle
                              : p.creditPanel.text,
                        },
                      }))
                    }
                  />
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Creator Credit Panel</span>
                </label>
                {workingPreset.creditPanel.enabled && (
                  <div className="stack-xs">
                    <input
                      className="input"
                      value={workingPreset.creditPanel.text}
                      onChange={(e) =>
                        setWorkingPreset((p) => ({
                          ...p,
                          creditPanel: { ...p.creditPanel, text: e.target.value },
                        }))
                      }
                    />
                    <input
                      className="input"
                      placeholder="Subtext..."
                      value={workingPreset.creditPanel.subtext ?? ""}
                      onChange={(e) =>
                        setWorkingPreset((p) => ({
                          ...p,
                          creditPanel: { ...p.creditPanel, subtext: e.target.value || null },
                        }))
                      }
                    />
                  </div>
                )}
              </div>
            )}

            {inspectorTab === "director" && (
              <div className="stack">
                <div className="card-elevated stack-xs">
                  <span className="field-label">AI Editing Director &amp; HUD Protection</span>
                  <div className="row">
                    {editPlan && <label className="field">
                      <span className="field-label">Reaction background</span>
                      <select className="select" value={editPlan.reactionBackground ?? "context"} onChange={event =>
                        setEditPlan({ ...editPlan, reactionBackground: event.target.value as "context" | "blurred-camera" })}>
                        <option value="context">Contextual footage</option><option value="blurred-camera">Blurred camera</option>
                      </select>
                    </label>}
<label className="field" style={{ flex: 1 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>Intensity</span>
                      <select
                        className="select"
                        aria-label="Editing Intensity"
                        value={aiIntensity}
                        onChange={(e) => setAiIntensity(e.target.value as EditingIntensity)}
                      >
                        <option value="restrained">Restrained</option>
                        <option value="balanced">Balanced</option>
                        <option value="energetic">Energetic</option>
                      </select>
                    </label>
                    <label className="field" style={{ flex: 1 }}>
                      <span className="muted" style={{ fontSize: 10.5 }}>Provider</span>
                      <select
                        className="select"
                        aria-label="AI Director Provider"
                        value={aiProvider}
                        onChange={(e) => setAiProvider(e.target.value as DirectorProvider)}
                      >
                        <option value="local-deterministic">Local Offline (Zero Key)</option>
                        <option value="gemini-api">Gemini API (Opt-In)</option>
                        <option value="openai-compatible">OpenAI-Compatible</option>
                      </select>
                    </label>
                  </div>
                  {aiProvider !== "local-deterministic" && (
                    <label className="row" style={{ cursor: "pointer", fontSize: 11 }}>
                      <input
                        type="checkbox"
                        checked={allowExternalTransfer}
                        onChange={(e) => setAllowExternalTransfer(e.target.checked)}
                      />
                      Allow external sanitized metadata transfer
                    </label>
                  )}
                  <div className="stack-xs" style={{ fontSize: 11.5 }}>
                    <label className="row" style={{ cursor: "pointer" }}>
                      <input type="checkbox" checked={removeDeadSpace} onChange={(e) => setRemoveDeadSpace(e.target.checked)} />
                      Cut dead-space pauses (sentence-safe)
                    </label>
                    <label className="row" style={{ cursor: "pointer" }}>
                      <input type="checkbox" checked={colorEnhance} onChange={(e) => setColorEnhance(e.target.checked)} />
                      Color grade enhancement
                    </label>
                    <label className="row" style={{ cursor: "pointer" }}>
                      <input type="checkbox" checked={normalizeLoudness} onChange={(e) => setNormalizeLoudness(e.target.checked)} />
                      EBU R128 loudness normalization (-14 LUFS)
                    </label>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      style={{ flex: 1 }}
                      disabled={directorBusy || !sourceMediaId}
                      onClick={() => void handleRunAiDirector()}
                    >
                      <Sparkles size={12} />
                      {directorBusy ? "Directing..." : "Generate Edit Plan"}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => void handleQualifyProvider()}>
                      <Shield size={12} />
                      Check AI
                    </button>
                  </div>
                  {providerQual && (
                    <div className="muted mono" style={{ fontSize: 10.5 }}>
                      {String(providerQual.provider)}: {String(providerQual.status)} ({String(providerQual.capabilityMode ?? providerQual.reason ?? "")})
                    </div>
                  )}
                  {editPlan && (
                    <div data-testid="edit-plan-summary" className="stack-xs" style={{ fontSize: 11, borderTop: "1px solid var(--border-subtle)", paddingTop: 6 }}>
                      <div className="row-between">
                        <strong>Active Edit Plan</strong>
                        <span className="mono">{editPlan.recommendation.providerUsed} / {editPlan.recommendation.modelUsed}</span>
                      </div>
                      <div className="muted mono" style={{ fontSize: 10 }}>
                        DNA v{editPlan.policyVersion ?? "1.0.0"} • Attr: {editPlan.sourceAttribution ?? "unverified"} • Transfer: {editPlan.recommendation.externalTransferAllowed ? "allowed" : "blocked"}
                        {editPlan.recommendation.requestedModel ? ` • Req: ${editPlan.recommendation.requestedModel}` : ""}
                        {editPlan.recommendation.reportedModel ? ` • Routed: ${editPlan.recommendation.reportedModel}` : ""}
                      </div>
                      {editPlan.recommendation.fallbackReason && (
                        <div className="muted mono" style={{ fontSize: 10, color: "#fbbf24" }}>
                          Fallback: {editPlan.recommendation.fallbackReason}
                        </div>
                      )}
                      {editPlan.policyEvidence && editPlan.policyEvidence.length > 0 && (
                        <div className="muted" style={{ fontSize: 10 }}>
                          Evidence: {editPlan.policyEvidence.slice(0, 3).join(" | ")}
                        </div>
                      )}
                      <div className="muted">
                        Segments: {editPlan.keepSegments.length} • Zooms: {editPlan.zoomEvents.length} • Speeds: {editPlan.speedSegments.length}
                      </div>
                      {editPlan.recommendation.hudProtectionNotes && (
                        <div className="muted" style={{ fontSize: 10.5 }}>
                          HUD Shield: {editPlan.recommendation.hudProtectionNotes}
                        </div>
                      )}
                      {activeZoomObj && selectedZoomIndex !== null && (
                        <div className="stack-xs" style={{ padding: 6, background: "rgba(10,13,20,0.6)", borderRadius: 5 }}>
                          <div className="row-between">
                            <strong>Selected Zoom #{selectedZoomIndex + 1}</strong>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => {
                                const next = {
                                  ...editPlan,
                                  zoomEvents: editPlan.zoomEvents.filter((_, i) => i !== selectedZoomIndex),
                                };
                                setEditPlan(next);
                                setSelectedZoomIndex(null);
                              }}
                            >
                              Remove
                            </button>
                          </div>
                          <div className="row">
                            <label className="field" style={{ flex: 1 }}>
                              <span className="muted" style={{ fontSize: 10 }}>Scale ({activeZoomObj.scale.toFixed(2)}×)</span>
                              <input
                                type="range"
                                min={1.04}
                                max={1.35}
                                step={0.02}
                                value={activeZoomObj.scale}
                                onChange={(e) => {
                                  const sc = Number(e.target.value);
                                  const next = {
                                    ...editPlan,
                                    zoomEvents: editPlan.zoomEvents.map((z, i) =>
                                      i === selectedZoomIndex ? { ...z, scale: sc } : z,
                                    ),
                                  };
                                  setEditPlan(next);
                                }}
                              />
                            </label>
                            <label className="field" style={{ flex: 1 }}>
                              <span className="muted" style={{ fontSize: 10 }}>Target</span>
                              <select
                                aria-label="Zoom Target"
                                className="select"
                                value={activeZoomObj.target}
                                onChange={(e) => {
                                  const target = e.target.value as "gameplay" | "facecam";
                                  setEditPlan({
                                    ...editPlan,
                                    zoomEvents: editPlan.zoomEvents.map((z, i) =>
                                      i === selectedZoomIndex ? { ...z, target } : z,
                                    ),
                                  });
                                }}
                              >
                                <option value="gameplay">Gameplay</option>
                                <option value="facecam">Facecam</option>
                              </select>
                            </label>
                          </div>
                          <div className="row">
                            <label className="field" style={{ flex: 1 }}>
                              <span className="muted" style={{ fontSize: 10 }}>Focal X ({Math.round(activeZoomObj.anchorX * 100)}%)</span>
                              <input
                                aria-label="Zoom Focal X"
                                type="range"
                                min={0.1}
                                max={0.9}
                                step={0.02}
                                value={activeZoomObj.anchorX}
                                onChange={(e) => {
                                  const ax = Number(e.target.value);
                                  setEditPlan({
                                    ...editPlan,
                                    zoomEvents: editPlan.zoomEvents.map((z, i) =>
                                      i === selectedZoomIndex ? { ...z, anchorX: ax } : z,
                                    ),
                                  });
                                }}
                              />
                            </label>
                            <label className="field" style={{ flex: 1 }}>
                              <span className="muted" style={{ fontSize: 10 }}>Focal Y ({Math.round(activeZoomObj.anchorY * 100)}%)</span>
                              <input
                                aria-label="Zoom Focal Y"
                                type="range"
                                min={0.1}
                                max={0.9}
                                step={0.02}
                                value={activeZoomObj.anchorY}
                                onChange={(e) => {
                                  const ay = Number(e.target.value);
                                  setEditPlan({
                                    ...editPlan,
                                    zoomEvents: editPlan.zoomEvents.map((z, i) =>
                                      i === selectedZoomIndex ? { ...z, anchorY: ay } : z,
                                    ),
                                  });
                                }}
                              />
                            </label>
                          </div>
                        </div>
                      )}
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            const nextRegions: NormalizedRect[] = [
                              ...(editPlan.protectedHudRegions ?? []),
                              { x: 0.1, y: 0.82, width: 0.8, height: 0.16 },
                            ];
                            const next = { ...editPlan, protectedHudRegions: nextRegions };
                            setEditPlan(next);
                            if (activeClip) void api.updateClipEditPlan(activeClip.id, next);
                          }}
                        >
                          + Lower HUD Guard
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setEditPlan(null);
                            if (activeClip) void api.updateClipEditPlan(activeClip.id, null);
                          }}
                        >
                          Clear Plan
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="card-elevated stack-xs">
                  <span className="field-label">Automatic Visual Quality Controller</span>
                  <select
                    className="select"
                    aria-label="QC Platform Profile"
                    value={workingPreset.outputAspectRatio === "1:1" ? "generic-1x1" : qcProfile}
                    onChange={(e) => setQcProfile(e.target.value as PlatformSafeProfile)}
                  >
                    <option value="generic-1x1">Generic 1:1</option>
                    <option value="generic-9x16">Generic 9:16 Safe Areas</option>
                    <option value="youtube-shorts">YouTube Shorts HUD Safe</option>
                    <option value="tiktok">TikTok Overlay Safe</option>
                    <option value="instagram-reels">Instagram Reels Safe</option>
                    <option value="facebook-reels">Facebook Reels Safe</option>
                    <option value="universal-9x16">Universal Cross-Platform Safe</option>
                  </select>
                  <button type="button" className="btn btn-sm" onClick={() => {
                    setQcProfile("universal-9x16");
                    setWorkingPreset(p => ({
                      ...p,
                      gameplay: { ...p.gameplay, fitMode: "solid-color", backgroundColor: "#000000",
                        contentFit: "contain", sourceBox: null, zoom: 1,
                        targetBox: { x: 0, y: .205, width: 1, height: .317 } },
                      facecam: { ...p.facecam, enabled: false },
                      captions: { ...p.captions, regionAnchor: "canvas", verticalPosNorm: .588,
                        positionXNorm: .5, marginHorizontalNorm: .19, scale: .83 },
                    }));
                    setBannerMsg("Full source retained, including any embedded camera. Check the exact frame before rendering.");
                  }}>Fit full source · Universal</button>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ flex: 1 }}
                      disabled={qcBusy || !sourceMediaId}
                      onClick={() => void handleRunVisualQc(false, false)}
                    >
                      Run Visual QC
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      style={{ flex: 1 }}
                      disabled={qcBusy || !sourceMediaId}
                      onClick={() => void handleRunVisualQc(true, Boolean(renderedVideoUrl))}
                    >
                      QC + Auto-Fix
                    </button>
                  </div>
                  {qcReport && (
                    <div data-testid="visual-qc-panel" className="stack-xs" style={{ fontSize: 11 }}>
                      <div className="row-between">
                        <strong>QC ({qcReport.profile})</strong>
                        <span className={`badge ${!qcReport.passed ? "badge-danger" : qcReport.needsHumanReview ? "badge-amber" : "badge-success"}`}>
                          {qcReport.passed ? (qcReport.needsHumanReview ? "NEEDS_REVIEW" : "PASS") : "REJECT"}
                        </span>
                      </div>
                      {qcReport.metrics && (
                        <div className="muted mono" style={{ fontSize: 10 }}>
                          {qcReport.metrics.outputAspectRatio ? `${String(qcReport.metrics.outputAspectRatio)} (${String(qcReport.metrics.outputResolution ?? "")})` : ""}
                          {qcReport.metrics.captionContrastRatio !== undefined ? ` • contrast ${String(qcReport.metrics.captionContrastRatio)}:1` : ""}
                        </div>
                      )}
                      {qcReport.autoCorrectionsApplied.length > 0 && (
                        <div style={{ color: "var(--accent)" }}>Fixed: {qcReport.autoCorrectionsApplied.join("; ")}</div>
                      )}
                      {qcReport.recompressionReport && qcReport.recompressionReport.ran && (
                        <div className="muted mono" style={{ fontSize: 10 }}>
                          Stress Test: PSNR {String(qcReport.recompressionReport.psnrDb)}dB • Edge {String(qcReport.recompressionReport.captionEdgeRetention)}
                        </div>
                      )}
                      <div className="stack-xs" style={{ maxHeight: 150, overflowY: "auto" }}>
                        {qcReport.findings.map((f) => (
                          <div key={f.checkId} className="muted">
                            <strong>[{f.severity.toUpperCase()}]</strong> {f.checkId}: {f.message}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {inspectorTab === "review" && (
              <div className="stack">
                <label className="field">
                  <span className="field-label">Render Encoder</span>
                  <select
                    className="select"
                    value={encoderChoice}
                    onChange={(e) => setEncoderChoice(e.target.value as EncoderChoice)}
                  >
                    <option value="auto">Auto (NVENC if available)</option>
                    <option value="h264_nvenc">NVIDIA NVENC (h264_nvenc)</option>
                    <option value="libx264">CPU (libx264)</option>
                  </select>
                </label>
                {activeJob && (
                  <div className="card-elevated stack-xs">
                    <div className="row-between">
                      <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                        {activeJob.stage.toUpperCase()}
                      </span>
                      <span className="mono" style={{ fontSize: 11.5 }}>
                        {Math.round(activeJob.progressPercent)}%
                      </span>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${activeJob.progressPercent}%` }} />
                    </div>
                    <div className="muted" style={{ fontSize: 11 }}>{activeJob.message}</div>
                  </div>
                )}
                {activeClip && (
                  <div className="card-elevated stack-xs">
                    <span className="field-label">Review &amp; Approval</span>
                    <textarea
                      className="textarea"
                      rows={2}
                      placeholder="Optional review note..."
                      value={reviewNote}
                      onChange={(e) => setReviewNote(e.target.value)}
                    />
                    <div className="row" style={{ flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-success"
                        disabled={busy || activeClip.status !== "READY_FOR_REVIEW"}
                        onClick={() => void handleReviewAction("approve")}
                      >
                        <CheckCircle2 size={12} />
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-warning"
                        disabled={busy || (activeClip.status !== "READY_FOR_REVIEW" && activeClip.status !== "APPROVED")}
                        onClick={() => void handleReviewAction("changes")}
                      >
                        <MessageSquareWarning size={12} />
                        Request Corrections
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy || activeClip.status !== "APPROVED"}
                        onClick={() => void handleReviewAction("deliver")}
                      >
                        <Send size={12} />
                        Deliver
                      </button>
                    </div>
                    {renderedVideoUrl && (
                      <a
                        className="btn btn-sm"
                        href={`/api/v1/exports/${encodeURIComponent(activeJob!.id)}/download`}
                        download
                      >
                        <Download size={12} />
                        Download MP4
                      </a>
                    )}
                  </div>
                )}
                {reviewEvents.length > 0 && (
                  <div className="stack-xs">
                    <span className="field-label">Review History</span>
                    {reviewEvents.map((ev) => (
                      <div key={ev.id} className="muted" style={{ fontSize: 11 }}>
                        <strong>{ev.action}</strong> — {ev.note || ""}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Preset Save / Import / Export Footer */}
            <div className="stack-xs" style={{ marginTop: "auto", paddingTop: 10, borderTop: "1px solid var(--border-subtle)" }}>
              <div className="row" style={{ gap: 5 }}>
                <button type="button" className="btn btn-sm" style={{ flex: 1 }} disabled={busy} onClick={() => void handleSavePresetUpdate()}>
                  <Save size={12} />
                  Update Preset
                </button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleDuplicatePreset()}>
                  <Copy size={12} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || Boolean(presets.find((p) => p.id === presetId)?.isSystem)}
                  onClick={() => void handleDeleteCustomPreset()}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <div className="row" style={{ gap: 5 }}>
                <input
                  className="input"
                  placeholder="New preset name..."
                  value={newPresetName}
                  onChange={(e) => setNewPresetName(e.target.value)}
                />
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleSaveAsNewPreset()}>
                  Save New
                </button>
                <button type="button" className="btn btn-sm" disabled={busy || !newPresetName.trim()} onClick={() => void handleRenameActivePreset()}>
                  Rename
                </button>
              </div>
              <div className="row" style={{ gap: 5 }}>
                <button type="button" className="btn btn-sm" style={{ flex: 1 }} onClick={handleExportPresetJson}>
                  <Download size={12} />
                  Export JSON
                </button>
                <label className="btn btn-sm" style={{ flex: 1, cursor: "pointer" }}>
                  <Upload size={12} />
                  Import JSON
                  <input
                    type="file"
                    accept=".json"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportPresetJson(f);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* BOTTOM PERSISTENT MULTI-TRACK TIMELINE */}
      <StudioTimeline
        clipDuration={clipDuration}
        fps={workingPreset.targetFps}
        clipTime={clipScrubSeconds}
        playing={playing}
        hasSource={Boolean(sourceStreamUrl)}
        captionCues={captionCues}
        editPlan={editPlan}
        simulateEditPlan={simulateEditPlan}
        selectedCue={selectedCue}
        selectedZoomIndex={selectedZoomIndex}
        canUndoCaptions={captionHistory.undo.length > 0}
        canRedoCaptions={captionHistory.redo.length > 0}
        canUndoEditPlan={editPlanHistory.undo.length > 0}
        canRedoEditPlan={editPlanHistory.redo.length > 0}
        thumbnails={timelineThumbnails}
        waveform={timelineWaveform}
        onTogglePlay={() => setPlaying((p) => !p)}
        onStepFrame={(dir) => {
          setPlaying(false);
          setClipScrubSeconds((t) =>
            Math.max(0, Math.min(clipDuration, Number((t + dir / workingPreset.targetFps).toFixed(3)))),
          );
        }}
        onScrub={(t) => {
          setPlaying(false);
          setClipScrubSeconds(t);
        }}
        onSelectCue={(idx) => {
          setSelectedCue(idx);
          if (idx !== null) setInspectorTab("captions");
        }}
        onSelectZoom={(idx) => {
          setSelectedZoomIndex(idx);
          if (idx !== null) setInspectorTab("director");
        }}
        onChangeCues={setCaptionCues}
        onChangeEditPlan={(plan) => {
          setEditPlan(plan);
          if (activeClip) void api.updateClipEditPlan(activeClip.id, plan);
        }}
        onSplitAtPlayhead={(t) => {
          const splitT = Number(Math.max(0.4, Math.min(clipDuration - 0.4, t)).toFixed(2));
          if (splitT <= 0.4 || splitT >= clipDuration - 0.4) return;
          const basePlan: EditPlan = editPlan ?? {
            policyVersion: "1.0.0",
            policyEvidence: ["Manual timeline split"],
            sourceAttribution: "cliporyx-generated",
            userOverrides: ["manual-timeline-split"],
            schemaVersion: "1.0.0",
            intensity: aiIntensity,
            removeDeadSpace: false,
            keepSegments: [
              { startSeconds: 0, endSeconds: clipDuration, reason: "full_interval", transitionOut: "none", transitionDurationSeconds: 0 },
            ],
            zoomEvents: [],
            speedSegments: [],
            colorGrade: { enabled: false, brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
            audio: { normalizeLoudness, targetLufs: -14, musicTrackPath: null, musicVolumeDb: -22, duckMusicUnderSpeech: true },
            recommendation: {
              providerUsed: "local-deterministic",
              modelUsed: "manual-studio",
              externalTransferAllowed: false,
              intensity: aiIntensity,
              recommendedTemplateId: workingPreset.templateId,
              recommendedCaptionPresetId: workingPreset.captions.presetId ?? "clean-pro",
              recommendedCaptionVerticalPosNorm: workingPreset.captions.verticalPosNorm,
              emphasisWordIndicesByCue: {},
              rationale: "Manual timeline segment split",
              fallbackReason: null,
            },
          };
          const nextKeeps: EditPlan["keepSegments"] = [];
          for (const seg of basePlan.keepSegments) {
            if (seg.startSeconds + 0.35 < splitT && splitT < seg.endSeconds - 0.35) {
              nextKeeps.push(
                { ...seg, endSeconds: splitT },
                { ...seg, startSeconds: splitT },
              );
            } else {
              nextKeeps.push(seg);
            }
          }
          const nextPlan = { ...basePlan, keepSegments: nextKeeps };
          setEditPlan(nextPlan);
          if (activeClip) void api.updateClipEditPlan(activeClip.id, nextPlan);
          setBannerMsg(`Split segment at ${splitT.toFixed(2)}s (${nextKeeps.length} segments).`);
        }}
        onTrimClip={(edge, t) => {
          if (edge === "start") {
            const nextStart = Number((startSeconds + t).toFixed(2));
            if (nextStart >= endSeconds - 0.4) return;
            setStartSeconds(nextStart);
            const trimmed = trimTimeline(captionCues, editPlan, t, clipDuration);
            setCaptionCues(trimmed.cues);
            setEditPlan(trimmed.plan);
            setClipScrubSeconds(0);
            setBannerMsg(`Trimmed clip start to ${nextStart.toFixed(2)}s.`);
          } else {
            const nextEnd = Number((startSeconds + t).toFixed(2));
            if (nextEnd <= startSeconds + 0.4) return;
            const nextDur = nextEnd - startSeconds;
            setEndSeconds(nextEnd);
            const trimmed = trimTimeline(captionCues, editPlan, 0, nextDur);
            setCaptionCues(trimmed.cues);
            setEditPlan(trimmed.plan);
            setClipScrubSeconds(Math.min(clipScrubSeconds, nextDur));
            setBannerMsg(`Trimmed clip end to ${nextEnd.toFixed(2)}s.`);
          }
        }}
        onToggleSimulateEditPlan={setSimulateEditPlan}
        onUndoCaptions={() => dispatchCaptionHistory({ type: "undo" })}
        onRedoCaptions={() => dispatchCaptionHistory({ type: "redo" })}
        onUndoEditPlan={() => dispatchEditPlanHistory({ type: "undo" })}
        onRedoEditPlan={() => dispatchEditPlanHistory({ type: "redo" })}
        onError={setErrorMsg}
      />
    </div>
  );
}
