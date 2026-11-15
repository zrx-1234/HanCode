import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { SkillRecord } from "./types";

export type PythonCheck = {
  available: boolean;
  executable: string | undefined;
  message: string;
};

// On Windows, python3/python are usually resolved via PATHEXT, so shell:true is required.
const SHELL = process.platform === "win32";

/** Finds a usable Python interpreter, preferring `python3` then `python`. */
export function detectPython(): string | undefined {
  for (const candidate of ["python3", "python"]) {
    try {
      const result = spawnSync(candidate, ["--version"], { stdio: "pipe", shell: SHELL });
      if (result.status === 0) return candidate;
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

/** Legacy probe used when a manifest declares no `pythonProbe`: the ppt-master pipeline's packages. */
const DEFAULT_PROBE = ["pptx", "fitz", "mammoth", "PIL"];

/**
 * Modules a skill's dependency check should probe:
 * - manifest `pythonProbe` present (even empty) → used as-is (empty = stdlib-only skill)
 * - otherwise → the legacy ppt-master probe, so existing manifests keep their behavior
 */
export function probeModulesFor(skill: SkillRecord): string[] {
  return skill.manifest.pythonProbe ?? DEFAULT_PROBE;
}

/**
 * Checks whether the skill's Python dependencies look installed by probing a
 * representative subset. Never throws - returns a human-readable message the
 * agent can relay to the user when something is missing.
 */
export function checkSkillDeps(skill: SkillRecord, executable?: string): PythonCheck {
  const python = executable ?? detectPython();
  if (!python) {
    return {
      available: false,
      executable: undefined,
      message: "Python not found. Install Python 3 and ensure 'python3' (or 'python' on Windows) is on PATH.",
    };
  }
  const modules = probeModulesFor(skill);
  if (modules.length === 0) {
    return { available: true, executable: python, message: `Python ready (${python}); this skill needs no third-party packages.` };
  }
  const probe = spawnSync(python, ["-c", `import ${modules.join(", ")}`], { stdio: "pipe", shell: SHELL });
  if (probe.status !== 0) {
    const reqPath = skill.manifest.requirements
      ? join(skill.dir, skill.manifest.requirements).replace(/\\/g, "/")
      : `${skill.dir.replace(/\\/g, "/")}/requirements.txt`;
    return {
      available: false,
      executable: python,
      message: `Python found (${python}) but required packages are missing. Install them:\n  ${python} -m pip install -r ${reqPath}`,
    };
  }
  return { available: true, executable: python, message: `Python ready (${python}).` };
}
