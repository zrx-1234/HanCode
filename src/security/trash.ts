import { existsSync } from "node:fs";
import { cp, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { getDataDir } from "../config";

/**
 * Moves a path out of the workspace into a recoverable location instead of
 * hard-deleting: the OS Recycle Bin when a native mechanism is available,
 * otherwise a HanCode-managed quarantine directory under `getDataDir()/trash`.
 * Hard deletion is only ever a last-resort cleanup *after* a successful copy in
 * the cross-volume quarantine fallback.
 */

export type TrashKind = "os-recycle-bin" | "hancode-quarantine";

export type TrashResult = {
  ok: boolean;
  kind: TrashKind;
  /** The path it ended up at (or the original path on failure). */
  location: string;
  error?: string;
};

export type TrashDeps = {
  /** Override child-process spawning (returns the exit code); used by tests. */
  spawnExit?: (cmd: string[]) => Promise<number>;
  platform?: string;
};

export async function moveToTrash(absPath: string, deps: TrashDeps = {}): Promise<TrashResult> {
  if (!existsSync(absPath)) {
    return { ok: false, kind: "hancode-quarantine", location: absPath, error: "Path does not exist." };
  }
  const isDir = (await stat(absPath)).isDirectory();
  const platform = deps.platform ?? process.platform;
  const spawnExit = deps.spawnExit ?? defaultSpawnExit;

  // HANCODE_TRASH=quarantine forces everything into HanCode's own recoverable
  // dir (no OS Recycle Bin); also keeps tests hermetic.
  if (process.env.HANCODE_TRASH !== "quarantine") {
    const osResult = await recycleViaOs(absPath, isDir, platform, spawnExit);
    if (osResult.ok) return osResult;
  }
  return quarantine(absPath);
}

/** Moves into `dataDir/trash` and records the original path in a sidecar. */
export async function quarantine(absPath: string): Promise<TrashResult> {
  const trashDir = join(getDataDir(), "trash");
  await mkdir(trashDir, { recursive: true });
  const stamp = `${Date.now()}_${process.pid}`;
  const moved = join(trashDir, `${stamp}_${basename(absPath)}`);

  try {
    await rename(absPath, moved);
  } catch {
    // Cross-volume move: copy fully first, then remove the original only after
    // the data is safe in quarantine.
    await cp(absPath, moved, { recursive: true });
    await rm(absPath, { recursive: true, force: true });
  }

  await writeFile(`${moved}.meta.json`, JSON.stringify({ original: absPath, time: new Date().toISOString() }, null, 2), "utf8");
  return { ok: true, kind: "hancode-quarantine", location: moved };
}

/* --- platform helpers --- */

async function recycleViaOs(absPath: string, isDir: boolean, platform: string, spawnExit: (cmd: string[]) => Promise<number>): Promise<TrashResult> {
  if (platform === "win32") {
    const method = isDir ? "DeleteDirectory" : "DeleteFile";
    const escaped = absPath.replace(/'/g, "''");
    const script = `Add-Type -AssemblyName Microsoft.VisualBasic
try { [Microsoft.VisualBasic.FileIO.FileSystem]::${method}('${escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin') } catch { exit 1 }`;
    const exit = await spawnExit(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script]);
    if (exit === 0) return { ok: true, kind: "os-recycle-bin", location: absPath };
    return { ok: false, kind: "os-recycle-bin", location: absPath, error: `PowerShell exited ${exit}` };
  }

  if (platform === "darwin") {
    const exit = await spawnExit(["osascript", "-e", `tell application "Finder" to delete POSIX file "${absPath}"`]);
    if (exit === 0) return { ok: true, kind: "os-recycle-bin", location: absPath };
    return { ok: false, kind: "os-recycle-bin", location: absPath, error: `osascript exited ${exit}` };
  }

  for (const tool of [["gio", "trash", "--"], ["trash-put"]]) {
    const exit = await spawnExit([...tool, absPath]);
    if (exit === 0) return { ok: true, kind: "os-recycle-bin", location: absPath };
  }
  return { ok: false, kind: "os-recycle-bin", location: absPath, error: "No Linux trash tool is available." };
}

function defaultSpawnExit(cmd: string[]): Promise<number> {
  const proc = Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
  return proc.exited;
}