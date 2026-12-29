#!/usr/bin/env node
/**
 * Cliporyx — Standalone Local Auto-Clipping Workflow CLI
 *
 * Operates purely against the local Fastify API & Python engine without requiring
 * any LLM, cloud API key, or external publishing service.
 *
 * Usage:
 *   node scripts/local_auto_clip.mjs --file "C:\Streams\my-vod.mp4" --wait
 */

import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    file: { type: "string", short: "f" },
    url: { type: "string", default: "http://127.0.0.1:4010" },
    creator: { type: "string" },
    preset: { type: "string", default: "auto" },
    title: { type: "string", default: "Local Auto Highlight" },
    "target-duration": { type: "string", default: "28" },
    "min-duration": { type: "string", default: "15" },
    "max-duration": { type: "string", default: "45" },
    candidates: { type: "string", default: "5" },
    count: { type: "string", default: "1" },
    "caption-model": { type: "string", default: "base" },
    "caption-style": { type: "string", default: "clean" },
    language: { type: "string", default: "auto" },
    hinglish: { type: "boolean", default: false },
    "profanity-filter": { type: "boolean", default: false },
    "exclude-cam": { type: "boolean", default: false },
    "no-speech": { type: "boolean", default: false },
    "no-facecam": { type: "boolean", default: false },
    "no-captions": { type: "boolean", default: false },
    start: { type: "string" },
    end: { type: "string" },
    encoder: { type: "string", default: "auto" },
    wait: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
  allowPositionals: true,
});

if (values.help || !values.file) {
  console.log(`Cliporyx — Local Auto-Clip CLI (zero-LLM local workflow)

Required:
  --file, -f <path>          Local recording path inside Settings.allowedSourceDirs

Options:
  --url <apiBase>            API base URL (default: http://127.0.0.1:4010)
  --creator <workspaceId>    Creator workspace ID (defaults to first workspace)
  --preset <presetId|auto>   Preset ID or 'auto' (default: auto)
  --title <prefix>           Clip title prefix (default: Local Auto Highlight)
  --target-duration <sec>    Target clip duration in seconds (default: 28)
  --min-duration <sec>       Min clip duration in seconds (default: 15)
  --max-duration <sec>       Max clip duration in seconds (default: 45)
  --candidates <n>           Number of highlight candidates to rank (default: 5)
  --count <n>                Number of top candidates to render, 1..3 (default: 1)
  --caption-model <m>        tiny | base | small (default: base)
  --caption-style <s>        clean | keyword-emphasis | active-word | none (default: clean)
  --language <lang>          auto | en | hi (default: auto)
  --hinglish                 Transliterate Hindi Devanagari to Hinglish
  --profanity-filter         Mask common profanity tokens
  --exclude-cam              Apply gameplay crop exclusion when embedded facecam detected
  --no-speech                Skip Whisper boost inside highlight ranking
  --no-facecam               Skip YuNet facecam analysis
  --no-captions              Skip Whisper auto-captioning on selected clip(s)
  --start <sec>              Optional explicit start timestamp override
  --end <sec>                Optional explicit end timestamp override
  --encoder <e>              auto | h264_nvenc | libx264 (default: auto)
  --wait                     Poll queued render job(s) until COMPLETED or FAILED
  --json                     Emit machine-readable JSON summary
`);
  process.exit(values.help ? 0 : 1);
}

const baseUrl = String(values.url).replace(/\/+$/, "");

async function apiJson(endpoint, init = {}) {
  const res = await fetch(`${baseUrl}${endpoint}`, init);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${endpoint}: ${body?.error || text}`);
  }
  return body;
}

async function pollJob(jobId) {
  const deadline = Date.now() + 10 * 60 * 1000;
  let lastPct = -1;
  while (Date.now() < deadline) {
    const { job } = await apiJson(`/api/v1/jobs/${encodeURIComponent(jobId)}`);
    if (!values.json && job.progressPercent !== lastPct) {
      lastPct = job.progressPercent;
      console.log(`  [${job.id}] ${job.status} (${job.stage} ${job.progressPercent}%): ${job.message}`);
    }
    if (job.status === "COMPLETED" || job.status === "FAILED") {
      return job;
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function main() {
  const payload = {
    filePath: path.resolve(String(values.file)),
    creatorWorkspaceId: values.creator || undefined,
    presetId: values.preset,
    titlePrefix: values.title,
    targetDurationSeconds: Number(values["target-duration"]),
    minDurationSeconds: Number(values["min-duration"]),
    maxDurationSeconds: Number(values["max-duration"]),
    candidateCount: Number(values.candidates),
    renderCount: Number(values.count),
    includeSpeech: !values["no-speech"],
    detectFacecam: !values["no-facecam"],
    generateCaptions: !values["no-captions"],
    captionModel: values["caption-model"],
    captionStyle: values["caption-style"],
    captionLanguage: values.language,
    hinglish: Boolean(values.hinglish),
    profanityFilter: Boolean(values["profanity-filter"]),
    excludeEmbeddedFacecamFromGameplay: Boolean(values["exclude-cam"]),
    startSeconds: values.start !== undefined ? Number(values.start) : undefined,
    endSeconds: values.end !== undefined ? Number(values.end) : undefined,
    encoder: values.encoder,
  };

  if (!values.json) {
    console.log(`Submitting local auto-clip workflow for ${payload.filePath} -> ${baseUrl}`);
  }

  const workflow = await apiJson("/api/v1/automation/local-clip-workflow", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (values.wait) {
    for (const item of workflow.clips) {
      item.job = await pollJob(item.job.id);
      const detail = await apiJson(`/api/v1/clip-requests/${encodeURIComponent(item.clipRequest.id)}`);
      item.clipRequest = detail.clipRequest;
    }
  }

  if (values.json) {
    console.log(JSON.stringify(workflow, null, 2));
    return;
  }

  console.log(`\nSource: ${workflow.mediaSource.displayName} (${workflow.mediaSource.probe?.durationSeconds?.toFixed(2)}s)`);
  if (workflow.highlights) {
    console.log(`Ranked ${workflow.highlights.candidates.length} heuristic highlight candidate(s):`);
    for (const c of workflow.highlights.candidates) {
      console.log(`  #${c.rank}: ${c.startSeconds.toFixed(2)}s-${c.endSeconds.toFixed(2)}s (score=${c.heuristicScore}) — ${c.reasons.join("; ")}`);
    }
  }
  if (workflow.facecamDetection) {
    console.log(`Facecam Detection: ${workflow.facecamDetection.status} (${Math.round(workflow.facecamDetection.confidence * 100)}%) — ${workflow.facecamDetection.reason}`);
  }
  console.log(`\nCreated & queued ${workflow.clips.length} clip request(s) [Policy: ${workflow.reviewPolicy}]:`);
  for (const item of workflow.clips) {
    console.log(
      `  - Request ${item.clipRequest.id}: status=${item.clipRequest.status}, approval=${item.clipRequest.approvalStatus}, captions=${item.clipRequest.captionCues.length} cue(s), artifact=${item.clipRequest.outputArtifactName || "(pending)"}`,
    );
  }
  console.log("\nReview clips in Web Studio before calling approve/deliver.");
}

main().catch((err) => {
  console.error(`Local auto-clip workflow failed: ${err.message}`);
  process.exit(1);
});
