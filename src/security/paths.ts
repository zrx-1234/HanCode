import { lstat, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { UserVisibleError } from "../utils/errors";
import { EMPTY_RULES, isDeniedRead, isDeniedWrite, type GlobalRules } from "./rules";

export type ResolvedWorkspacePath = {
  absolutePath: string;
  relativePath: string;
  /** True when the path is inside the base root (workspace reads can go outside). */
  insideBase: boolean;
};

const URL_LIKE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE = /^[a-zA-Z]:[\\/]/;

export function assertInsideWorkspace(workspaceRoot: string, candidate: string): string {
  const rel = relative(workspaceRoot, candidate);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return rel || ".";
  throw new UserVisibleError(`Path escapes workspace: ${candidate}`);
}

/** True if `candidate` is `root` itself or nested below it. Both must be absolute. */
export function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** True if `candidate` is inside any of the given roots. Used to trust bundled skill dirs. */
export function isInsideAnyRoot(roots: string[], candidate: string): boolean {
  return roots.some(root => isInsideRoot(root, candidate));
}

/**
 * Resolves a path for READING. Reads are machine-wide: relative paths resolve
 * against `baseRoot` (the workspace or cwd), absolute paths may point anywhere,
 * and the only boundary is the deny_read section of the global rules file.
 */
export async function resolveReadPath(
  baseRoot: string,
  inputPath: string,
  rules: GlobalRules = EMPTY_RULES,
): Promise<ResolvedWorkspacePath> {
  validateInputPath(inputPath);

  const candidate = isAbsolute(inputPath) ? resolve(inputPath) : resolve(baseRoot, inputPath);
  let real: string;
  try {
    real = await realpath(candidate);
  } catch {
    throw new UserVisibleError(`Path does not exist: ${inputPath}`);
  }
  if (isDeniedRead(real, rules)) {
    throw new UserVisibleError(`Path is denied by the global rules file (rules.md): ${inputPath}`);
  }
  return { absolutePath: real, relativePath: displayPath(baseRoot, real), insideBase: isInsideRoot(baseRoot, real) };
}

/**
 * Resolves a path for WRITING (write_file / edit_file / delete_file). Writes
 * are strictly workspace-bound, must not hit deny_write (or deny_read) rules,
 * and can never target the always-protected files (rules.md, hancode.config.json).
 */
export async function resolveWritePath(
  workspaceRoot: string,
  inputPath: string,
  options: { mustExist?: boolean } = {},
  rules: GlobalRules = EMPTY_RULES,
): Promise<ResolvedWorkspacePath> {
  validateInputPath(inputPath);

  const candidate = isAbsolute(inputPath) ? resolve(inputPath) : resolve(workspaceRoot, inputPath);
  assertInsideWorkspace(workspaceRoot, candidate);
  assertNotDeniedWrite(workspaceRoot, candidate, rules);

  if (options.mustExist) {
    const real = await realpath(candidate);
    assertInsideWorkspace(workspaceRoot, real);
    assertNotDeniedWrite(workspaceRoot, real, rules);
    return { absolutePath: real, relativePath: displayPath(workspaceRoot, real), insideBase: true };
  }

  // New file: the parent must exist inside the workspace and no symlink
  // segment may escape it (same checks the old resolver performed).
  const parent = await nearestExistingParent(candidate);
  const realParent = await realpath(parent);
  assertInsideWorkspace(workspaceRoot, realParent);
  assertNotDeniedWrite(workspaceRoot, realParent, rules);
  await rejectEscapingSymlinkSegments(workspaceRoot, candidate);

  return { absolutePath: candidate, relativePath: displayPath(workspaceRoot, candidate), insideBase: true };
}

function validateInputPath(inputPath: string): void {
  if (!inputPath.trim()) throw new UserVisibleError("Path cannot be empty.");
  if (inputPath.startsWith("\\\\") || inputPath.startsWith("//")) {
    throw new UserVisibleError("UNC/network paths are not allowed.");
  }
  if (URL_LIKE.test(inputPath) && !WINDOWS_DRIVE.test(inputPath)) {
    throw new UserVisibleError("URL-like paths are not allowed.");
  }
}

function assertNotDeniedWrite(workspaceRoot: string, candidate: string, rules: GlobalRules): void {
  if (isDeniedWrite(candidate, rules)) {
    throw new UserVisibleError(`Path is denied by the global rules file (rules.md): ${relative(workspaceRoot, candidate) || candidate}`);
  }
}

/** Workspace-relative when inside the base root, otherwise the absolute path. */
function displayPath(baseRoot: string, absolutePath: string): string {
  if (isInsideRoot(baseRoot, absolutePath)) {
    return relative(baseRoot, absolutePath).replace(/\\/g, "/") || ".";
  }
  return absolutePath.replace(/\\/g, "/");
}

async function nearestExistingParent(path: string): Promise<string> {
  let current = path;
  while (current && current !== resolve(current, "..")) {
    try {
      const s = await stat(current);
      if (s.isDirectory()) return current;
      return resolve(current, "..");
    } catch {
      current = resolve(current, "..");
    }
  }
  throw new UserVisibleError("No existing parent directory found.");
}

async function rejectEscapingSymlinkSegments(workspaceRoot: string, target: string): Promise<void> {
  const rel = relative(workspaceRoot, target);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new UserVisibleError("Path escapes workspace.");
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  let current = workspaceRoot;
  for (const part of parts.slice(0, -1)) {
    current = `${current}${sep}${part}`;
    try {
      const s = await lstat(current);
      if (s.isSymbolicLink()) {
        const real = await realpath(current);
        assertInsideWorkspace(workspaceRoot, real);
      }
    } catch {
      return;
    }
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path)).isDirectory();
}

export async function isSymlink(path: string): Promise<boolean> {
  return (await lstat(path)).isSymbolicLink();
}