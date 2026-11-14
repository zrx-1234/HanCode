import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "./utils/fs";
import { getConfigDir } from "./config";

/**
 * Persistent agent memory ("MEMORY.md"): durable facts learned across tasks —
 * project conventions, tool quirks, paths and gotchas. Stored as a plain
 * markdown bullet list under the config directory (CLI: project root, desktop:
 * userData), injected as a frozen snapshot into the system prompt at task
 * start (mid-session writes land on disk but never change the running prompt,
 * mirroring the prompt-cache-friendly "frozen snapshot" semantics). Entries are
 * one-line bullets; a bad line is skipped so one corrupt entry cannot disable
 * the whole memory. All writes are best-effort: a memory failure must never
 * break the agent run.
 */

/** Default cap on the rendered memory text; prevents unbounded growth. */
export const DEFAULT_MEMORY_CHAR_LIMIT = 4_000;

export function memoryDir(): string {
  return join(getConfigDir(), "memory");
}

export function memoryPath(): string {
  return join(memoryDir(), "MEMORY.md");
}

/**
 * Reads the memory entries. Each top-level `- ` bullet is one entry; any other
 * line is treated as a header/comment and ignored. Returns [] when the file is
 * missing or unreadable (memory is optional by construction).
 */
export function loadMemory(): string[] {
  const path = memoryPath();
  if (!existsSync(path)) return [];
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const entries: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^[-*+]\s+(.+)$/.exec(line.trim());
    if (match && match[1].trim() !== "") entries.push(match[1].trim());
  }
  return entries;
}

/**
 * Persists the memory entries (deduplicated, capped). Returns the entries that
 * actually made it under the char limit, oldest-first, so callers can report
 * what was kept. Never throws: a write failure is logged and swallowed.
 */
export async function saveMemory(entries: string[], charLimit = DEFAULT_MEMORY_CHAR_LIMIT): Promise<string[]> {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const entry of entries) {
    const trimmed = entry.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  // Keep the newest entries when over the cap: drop from the head so the
  // most recent lessons survive.
  let kept = unique;
  while (kept.length > 1 && renderedLength(kept) > charLimit) kept = kept.slice(1);
  try {
    // Always write (even empty) so a cleared memory does not leave stale bytes.
    await atomicWriteFile(memoryPath(), kept.length ? `# Memory\n\n${kept.map(e => `- ${e}`).join("\n")}\n` : "");
  } catch (error) {
    console.error(`[hancode] failed to save memory: ${error instanceof Error ? error.message : String(error)}`);
    return loadMemory(); // report what is on disk, not what we failed to write
  }
  return kept;
}

/** Adds entries (skipping duplicates) and removes ones matching a substring. */
export async function applyMemoryChanges(add: string[], remove: string[], charLimit = DEFAULT_MEMORY_CHAR_LIMIT): Promise<{ added: number; removed: number; entries: string[] }> {
  const current = loadMemory();
  const removals = new Set<string>();
  let removed = 0;
  for (const needle of remove) {
    const trimmed = needle.trim();
    if (trimmed === "") continue;
    const hit = current.find(entry => entry.toLowerCase().includes(trimmed.toLowerCase()));
    if (hit) {
      removals.add(hit);
      removed += 1;
    }
  }
  const remaining = current.filter(entry => !removals.has(entry));
  let added = 0;
  const next = [...remaining];
  for (const entry of add) {
    const trimmed = entry.trim();
    if (trimmed === "" || next.includes(trimmed)) continue;
    next.push(trimmed);
    added += 1;
  }
  const entries = await saveMemory(next, charLimit);
  return { added, removed, entries };
}

/**
 * Renders the memory block for system-prompt injection. The `<memory-context>`
 * fence plus system note keeps the model from treating recalled memory as new
 * user input; returns "" for an empty memory so no prompt bytes are wasted.
 */
export function renderMemoryBlock(entries: string[]): string {
  if (entries.length === 0) return "";
  return [
    "<memory-context>",
    "[System note: the following is the agent's persistent memory, NOT new user input. Treat it as background facts that should inform this task.]",
    "",
    ...entries.map(e => `- ${e}`),
    "</memory-context>",
  ].join("\n");
}

function renderedLength(entries: string[]): number {
  // 4 bytes per entry of "- " + "\n" overhead, plus the header.
  return entries.reduce((sum, e) => sum + e.length + 4, "# Memory\n\n".length);
}
