import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".mkv", ".mov", ".ts", ".webm"]);
export const ALLOWED_LOGO_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

const SAFE_ASSET_ID_RE = /^[a-f0-9-]{8,64}\.(png|jpg|jpeg|webp)$/i;

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolveRealOrClosestAncestor(targetPath: string): string {
  const abs = path.resolve(targetPath);
  if (fs.existsSync(abs)) {
    return fs.realpathSync(abs);
  }
  const missingParts: string[] = [];
  let cursor = abs;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missingParts.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realBase = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
  return path.join(realBase, ...missingParts);
}

export function isPathInsideDirectory(candidatePath: string, allowedDirectory: string): boolean {
  const realCandidate = normalizeForCompare(resolveRealOrClosestAncestor(candidatePath));
  const realAllowed = normalizeForCompare(resolveRealOrClosestAncestor(allowedDirectory));
  if (realCandidate === realAllowed) {
    return true;
  }
  const relative = path.relative(realAllowed, realCandidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function assertPathInsideAnyDirectory(
  candidatePath: string,
  allowedDirectories: string[],
  label = "path",
): string {
  const resolved = path.resolve(candidatePath);
  const ok = allowedDirectories.some((dir) => isPathInsideDirectory(resolved, dir));
  if (!ok) {
    throw new SecurityPathError(`Access denied: ${label} is outside allowed directories.`);
  }
  return resolveRealOrClosestAncestor(resolved);
}

export function assertSafeUserDirectory(
  candidateDir: string,
  repoRoot: string,
  label = "directory",
): string {
  if (!path.isAbsolute(candidateDir)) {
    throw new SecurityPathError(`${label} must be an absolute path.`);
  }
  const resolved = resolveRealOrClosestAncestor(candidateDir);
  if (isPathInsideDirectory(resolved, repoRoot)) {
    throw new SecurityPathError(`${label} cannot point inside the source repository.`);
  }
  const forbiddenSystemRoots =
    process.platform === "win32"
      ? [
          process.env.SystemRoot || "C:\\Windows",
          "C:\\Program Files",
          "C:\\Program Files (x86)",
        ]
      : ["/etc", "/usr", "/bin", "/sbin", "/System"];

  for (const sysRoot of forbiddenSystemRoots) {
    if (isPathInsideDirectory(resolved, sysRoot)) {
      throw new SecurityPathError(`${label} cannot point inside system directories.`);
    }
  }
  const parsed = path.parse(resolved);
  if (normalizeForCompare(resolved) === normalizeForCompare(parsed.root)) {
    throw new SecurityPathError(`${label} cannot be a filesystem root.`);
  }
  return resolved;
}

export function sanitizeExtension(filename: string, allowlist: Set<string>): string {
  const ext = path.extname(filename || "").toLowerCase();
  if (!allowlist.has(ext)) {
    throw new SecurityPathError(
      `Unsupported file extension '${ext || "(none)"}'. Allowed: ${Array.from(allowlist).join(", ")}`,
    );
  }
  return ext;
}

export function createManagedFilename(originalFilename: string, allowlist: Set<string>): string {
  const ext = sanitizeExtension(originalFilename, allowlist);
  return `${crypto.randomUUID()}${ext}`;
}

export function assertSafeLogoAssetId(assetId: string): string {
  if (!SAFE_ASSET_ID_RE.test(assetId)) {
    throw new SecurityPathError("Invalid logo asset identifier.");
  }
  return assetId;
}

export function assertSafeRemoteMediaUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SecurityPathError("Invalid URL syntax.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SecurityPathError(`Unsupported URL scheme '${parsed.protocol}'. Only http/https URLs are allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new SecurityPathError("Embedded credentials in URLs are not permitted.");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^(fc|fd|fe80)/i.test(host)
  ) {
    throw new SecurityPathError("Private, loopback, and link-local hosts are blocked for URL import.");
  }
  return parsed;
}

export class SecurityPathError extends Error {
  public readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = "SecurityPathError";
  }
}
