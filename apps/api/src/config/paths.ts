import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface RuntimePaths {
  repoRoot: string;
  enginePythonDir: string;
  pythonExecutable: string;
  appDataDir: string;
  localDataDir: string;
  dbPath: string;
  uploadsDir: string;
  logosDir: string;
  scratchDir: string;
  defaultOutputDir: string;
  defaultAllowedSourceDirs: string[];
}

function defaultAppDataBase(): string {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "OpenStreamClipper");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "OpenStreamClipper");
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "open-stream-clipper");
}

function defaultLocalDataBase(): string {
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "OpenStreamClipper");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Caches", "OpenStreamClipper");
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "open-stream-clipper");
}

export function resolveRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // apps/api/src/config -> repoRoot (4 levels up) or apps/api/dist/config (4 levels up)
  return path.resolve(here, "../../../..");
}

export function resolvePythonExecutable(enginePythonDir: string): string {
  const envOverride = process.env.OSC_PYTHON_BIN;
  if (envOverride && fs.existsSync(envOverride)) {
    return envOverride;
  }
  const venvPython =
    process.platform === "win32"
      ? path.join(enginePythonDir, ".venv", "Scripts", "python.exe")
      : path.join(enginePythonDir, ".venv", "bin", "python");
  // Health probes report a missing engine while persisted workspaces remain accessible.
  return venvPython;
}

export function createRuntimePaths(overrides?: Partial<{
  repoRoot: string;
  appDataDir: string;
  localDataDir: string;
  dbPath: string;
  defaultOutputDir: string;
  defaultAllowedSourceDirs: string[];
  pythonExecutable: string;
}>): RuntimePaths {
  const repoRoot = overrides?.repoRoot ? path.resolve(overrides.repoRoot) : resolveRepoRoot();
  const enginePythonDir = path.join(repoRoot, "engine", "python");
  const appDataDir = path.resolve(overrides?.appDataDir || process.env.OSC_DATA_DIR || defaultAppDataBase());
  const localDataDir = path.resolve(overrides?.localDataDir || process.env.OSC_LOCAL_DIR || defaultLocalDataBase());
  const dbPath = path.resolve(overrides?.dbPath || path.join(appDataDir, "open-stream-clipper.db"));
  const uploadsDir = path.join(localDataDir, "media", "uploads");
  const logosDir = path.join(localDataDir, "media", "logos");
  const scratchDir = path.join(localDataDir, "scratch");
  const defaultOutputDir = path.resolve(
    overrides?.defaultOutputDir || process.env.OSC_OUTPUT_DIR || path.join(os.homedir(), "Videos", "Open Stream Clipper"),
  );
  const videosDir = path.join(os.homedir(), "Videos");
  const defaultAllowedSourceDirs = overrides?.defaultAllowedSourceDirs
    ? overrides.defaultAllowedSourceDirs.map((d) => path.resolve(d))
    : [videosDir];

  const pythonExecutable = overrides?.pythonExecutable || resolvePythonExecutable(enginePythonDir);

  for (const dir of [appDataDir, localDataDir, uploadsDir, logosDir, scratchDir, defaultOutputDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return {
    repoRoot,
    enginePythonDir,
    pythonExecutable,
    appDataDir,
    localDataDir,
    dbPath,
    uploadsDir,
    logosDir,
    scratchDir,
    defaultOutputDir,
    defaultAllowedSourceDirs,
  };
}
