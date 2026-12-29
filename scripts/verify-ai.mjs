import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildApp } from '../apps/api/dist/app.js';

if (!process.argv.includes('--allow-external-transfer')) throw new Error('Explicit --allow-external-transfer is required. Only synthetic data will be sent.');
const root = path.resolve(import.meta.dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cliporyx-ai-10c-'));
const outputIndex = process.argv.indexOf('--output');
const output = outputIndex >= 0 ? path.resolve(process.argv[outputIndex + 1]) : null;
let built;
const evidence = { fixture: 'isolated synthetic media; separate database', workflows: {}, status: 'FAILED' };
const visual = p => ({ keepSegments: p.keepSegments.map(({startSeconds,endSeconds}) => ({startSeconds,endSeconds})), zoomEvents: p.zoomEvents.map(({startSeconds,endSeconds,target,scale,anchorX,anchorY,easing}) => ({startSeconds,endSeconds,target,scale,anchorX,anchorY,easing})), speedSegments: p.speedSegments.map(({startSeconds,endSeconds,speed}) => ({startSeconds,endSeconds,speed})),
  captionPreset: p.recommendation.recommendedCaptionPresetId, captionPosition: p.recommendation.recommendedCaptionVerticalPosNorm,
  emphasis: p.recommendation.emphasisWordIndicesByCue, colorGrade: p.colorGrade });
function provenance(p) {
  const r = p.recommendation;
  return { provider: r.providerUsed, requestedModel: r.requestedModel, reportedModel: r.reportedModel,
    reportedProvider: r.reportedProvider, fallback: r.fallbackReason,
    verified: r.providerUsed === 'openai-compatible' && !r.fallbackReason && r.requestedModel === 'auto' &&
      typeof r.reportedModel === 'string' && r.reportedModel !== 'auto' && Boolean(r.reportedProvider) };
}
try {
  const fixture = path.join(temp, 'synthetic.mp4');
  const py = path.join(root, 'engine/python/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const generated = spawnSync(py, ['-c', 'import sys; from pathlib import Path; from osc_engine.synthetic import generate_synthetic_stream_recording; generate_synthetic_stream_recording(Path(sys.argv[1]), duration_seconds=8)', fixture], { cwd: path.join(root, 'engine/python'), windowsHide: true, timeout: 60000 });
  if (generated.status !== 0) throw new Error('Synthetic fixture generation failed');
  if (process.platform !== 'win32') throw new Error('This verifier needs Windows speech synthesis for its non-private speech fixture.');
  const speech = path.join(temp, 'speech.wav');
  const voice = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile($env:CLIPORYX_TEST_SPEECH); $s.Speak("Wow, that was an amazing clutch. Keep watching the action right here."); $s.Dispose()'], { env: { ...process.env, CLIPORYX_TEST_SPEECH: speech }, windowsHide: true, timeout: 30000 });
  if (voice.status !== 0) throw new Error('Synthetic speech generation failed');
  const spokenFixture = path.join(temp, 'spoken.mp4');
  const mux = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', fixture, '-i', speech, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-af', 'apad', '-t', '8', spokenFixture], { windowsHide: true, timeout: 30000 });
  if (mux.status !== 0) throw new Error('Synthetic speech mux failed');
  built = await buildApp({ paths: { repoRoot: root, appDataDir: path.join(temp, 'data'), localDataDir: path.join(temp, 'local'), defaultOutputDir: path.join(temp, 'exports'), defaultAllowedSourceDirs: [temp] }, seedDefaultCreator: true });
  async function api(url, payload) {
    const r = await built.app.inject({ method: payload ? 'POST' : 'GET', url: '/api/v1' + url, ...(payload ? { payload } : {}) });
    if (r.statusCode >= 400) throw new Error(`API ${url}: ${r.statusCode} ${r.body}`);
    return r.json();
  }
  const source = (await api('/media/register-local', { filePath: spokenFixture })).mediaSource;
  const creator = (await api('/creators')).creators[0];
  const clip = (await api('/clip-requests', { sourcePlatform: 'studio', sourceMediaId: source.id, title: 'Synthetic AI verification', startSeconds: 0, endSeconds: 8, creatorWorkspaceId: creator.id, presetId: 'classic-streamer-pro', captionCues: [{ startSeconds: .4, endSeconds: 2.4, text: 'Synthetic clutch test right now!' }] })).clipRequest;
  const blocked = (await api(`/clip-requests/${clip.id}/ai-direct`, { provider: 'openai-compatible', model: 'auto', allowExternalTransfer: false })).editPlan;
  evidence.consentGuard = blocked.recommendation.fallbackReason === 'external_transfer_not_authorized';
  const started = performance.now();
  const live = (await api(`/clip-requests/${clip.id}/ai-direct`, { provider: 'openai-compatible', model: 'auto', allowExternalTransfer: true })).editPlan;
  evidence.workflows.aiAssisted = { ...provenance(live), elapsedMs: Math.round(performance.now() - started), visualChange: JSON.stringify(visual(live)) !== JSON.stringify(visual(blocked)), baseline: blocked, plan: live };
  let auto = await api('/automation/local-clip-workflow', { sourceId: source.id, presetId: 'auto', targetDurationSeconds: 6, minDurationSeconds: 3, maxDurationSeconds: 8, candidateCount: 1, renderCount: 1, includeSpeech: false, generateCaptions: true, captionModel: "base", captionLanguage: "en", detectFacecam: false, aiProvider: 'openai-compatible', aiModel: 'auto', allowExternalTransfer: true });
  evidence.automaticSelection = { count: auto.clips.length, diagnostics: auto.highlights?.diagnostics };
  if (!auto.clips.length) {
    // A synthetic color chart is not an artistic highlight. Exercise provider orchestration
    // with its whole interval while retaining the honest empty-selection result.
    auto = await api('/automation/local-clip-workflow', { sourceId: source.id, presetId: 'auto', startSeconds: 0, endSeconds: 8, renderCount: 1, includeSpeech: false, generateCaptions: true, captionModel: "base", captionLanguage: "en", detectFacecam: false, aiProvider: 'openai-compatible', aiModel: 'auto', allowExternalTransfer: true });
    evidence.syntheticIntervalFallback = true;
  }
  const automatic = auto.clips[0];
  const local = (await api(`/clip-requests/${automatic.clipRequest.id}/ai-direct`, { provider: 'local-deterministic' })).editPlan;
  evidence.workflows.surpriseMe = { ...provenance(automatic.clipRequest.editPlan), visualChange: JSON.stringify(visual(automatic.clipRequest.editPlan)) !== JSON.stringify(visual(local)), candidate: automatic.candidate, plan: automatic.clipRequest.editPlan, baseline: local };
  for (let n = 0; n < 180; n++) {
    const job = (await api(`/jobs/${automatic.job.id}`)).job;
    if (job.status === 'FAILED') throw new Error(`Synthetic workflow render failed: ${job.errorMessage || 'unknown'}`);
    if (job.status === 'COMPLETED') { evidence.syntheticRender = 'PASS'; break; }
    await new Promise(r => setTimeout(r, 500));
  }
  evidence.status = evidence.consentGuard && Object.values(evidence.workflows).every(w => w.verified && w.visualChange) && evidence.syntheticRender === 'PASS' ? 'PASS' : 'FAILED';
} catch (error) {
  evidence.error = error.message;
  process.exitCode = 1;
} finally {
  if (built) await built.app.close();
  // Only the uniquely created test directory can be removed; production data was never opened.
  if (path.dirname(temp) !== os.tmpdir() || !path.basename(temp).startsWith('cliporyx-ai-10c-')) throw new Error('Unsafe cleanup target');
  fs.rmSync(temp, { recursive: true, force: true });
  evidence.cleanedUp = !fs.existsSync(temp);
  if (output) fs.writeFileSync(output, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ status: evidence.status, consentGuard: evidence.consentGuard, workflows: Object.fromEntries(Object.entries(evidence.workflows).map(([k, w]) => [k, { verified: w.verified, reportedModel: w.reportedModel, reportedProvider: w.reportedProvider, visualChange: w.visualChange, elapsedMs: w.elapsedMs }])), cleanedUp: evidence.cleanedUp, error: evidence.error }, null, 2));
  if (evidence.status !== 'PASS') process.exitCode = 1;
}
