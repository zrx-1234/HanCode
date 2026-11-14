import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "../utils/fs";
import { getConfigDir } from "../config";

/**
 * Skill enable/disable state: which installed skills the user switched off.
 * Stored as `skills-state.json` in the config dir (CLI: project root, desktop:
 * userData) — independent of hancode.config.json so toggling never rewrites
 * the user's main config. Disabled names that no longer exist on disk are
 * harmless: the registry filter simply matches nothing for them. Reads are
 * fault-tolerant (missing/corrupt file → empty set) so a bad state file can
 * never break skill loading; writes are atomic.
 */

export function skillsStatePath(): string {
  return join(getConfigDir(), "skills-state.json");
}

/** Names of disabled skills; empty set when no state file exists or it is unreadable. */
export function loadDisabledSkills(): Set<string> {
  const path = skillsStatePath();
  if (!existsSync(path)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { disabled?: unknown };
    if (!Array.isArray(parsed.disabled)) return new Set();
    return new Set(parsed.disabled.filter((x): x is string => typeof x === "string" && x.trim() !== ""));
  } catch {
    return new Set();
  }
}

/** Persists the disabled-skill names. Never throws. */
export async function saveDisabledSkills(names: string[]): Promise<void> {
  try {
    await atomicWriteFile(skillsStatePath(), `${JSON.stringify({ disabled: [...new Set(names)] }, null, 2)}\n`);
  } catch (error) {
    console.error(`[hancode] failed to save skills state: ${error instanceof Error ? error.message : String(error)}`);
  }
}
