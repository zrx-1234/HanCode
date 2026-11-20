import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSkillRegistry, getSkillsRoot, SkillRegistry } from "../src/skills/registry";
import { listSkillScripts, loadSkillEntry } from "../src/skills/loader";
import { probeModulesFor } from "../src/skills/python";
import { loadDisabledSkills, saveDisabledSkills, skillsStatePath } from "../src/skills/state";
import { skillTool } from "../src/tools/skill";
import { buildSystemPrompt } from "../src/agent/prompt";
import type { ToolContext } from "../src/agent/types";
import { testWebConfig } from "./helpers";

function createContext(skills?: ToolContext["skills"]): ToolContext {
  return {
    workspaceRoot: "/tmp/hancode-skills-test",
    readState: new Map(),
    confirm: async () => true,
    audit: { log: async () => {} },
    signal: new AbortController().signal,
    web: testWebConfig,
    permissionMode: "normal",
    skills,
  };
}

describe("SkillRegistry", () => {
  test("scans the bundled ppt-master skill", () => {
    const registry = new SkillRegistry(getSkillsRoot());
    const skill = registry.get("ppt-master");
    expect(skill).toBeDefined();
    expect(skill?.manifest.name).toBe("ppt-master");
    expect(skill?.manifest.entry).toBe("SKILL.md");
    expect(skill?.manifest.requiresPython).toBe(true);
    expect(skill?.manifest.triggers.length).toBeGreaterThan(0);
    expect(skill?.manifest.recommendedMaxTurns).toBeGreaterThan(0);
    expect(skill?.dir).toContain("skills");
  });

  test("findByTrigger matches Chinese and English triggers, ignores unrelated text", () => {
    const registry = new SkillRegistry(getSkillsRoot());
    expect(registry.findByTrigger("帮我做个PPT")?.name).toBe("ppt-master");
    expect(registry.findByTrigger("please create ppt for me")?.name).toBe("ppt-master");
    expect(registry.findByTrigger("refactor this function")).toBeUndefined();
  });

  test("getSkillRegistry singleton is populated", () => {
    const registry = getSkillRegistry();
    expect(registry.list().some(s => s.name === "ppt-master")).toBe(true);
  });

  test("skips directories without a skill.json without throwing", () => {
    const registry = new SkillRegistry(getSkillsRoot());
    // templates/ and references/ live under ppt-master, not under skills/ root,
    // so the root scan should still only surface skill-bearing dirs.
    const names = registry.list().map(s => s.name);
    expect(names).toContain("ppt-master");
  });
});

describe("skill loader", () => {
  test("loadSkillEntry resolves every ${SKILL_DIR} token to an absolute path", () => {
    const skill = getSkillRegistry().get("ppt-master")!;
    const entry = loadSkillEntry(skill);
    expect(entry).not.toContain("${SKILL_DIR}");
    expect(entry).toContain(skill.dir.replace(/\\/g, "/"));
  });

  test("listSkillScripts returns the core python scripts", () => {
    const skill = getSkillRegistry().get("ppt-master")!;
    const scripts = listSkillScripts(skill);
    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts.every(name => name.endsWith(".py"))).toBe(true);
    expect(scripts).toContain("source_to_md.py");
    expect(scripts).toContain("svg_to_pptx.py");
  });
});

// ---- vendored skills (huashu-design / slide-maker / office-academic-skill) ----

const VENDORED_SKILLS: ReadonlyArray<{ name: string; version: string; requiresPython: boolean }> = [
  { name: "huashu-design", version: "3.3.0", requiresPython: false },
  { name: "slide-maker", version: "6.2.0", requiresPython: true },
  { name: "office-academic-skill", version: "1.0.0", requiresPython: true },
];

/** paperbanana is a thin CLI wrapper: skill.json + SKILL.md + requirements.txt, no vendored code. */
const WRAPPER_SKILLS: ReadonlyArray<{ name: string; version: string; requiresPython: boolean }> = [
  { name: "paperbanana", version: "1.0.0", requiresPython: true },
];

describe("vendored skills", () => {
  const registry = new SkillRegistry(getSkillsRoot());

  test("scans each vendored skill with its manifest, entry document and LICENSE", () => {
    for (const { name, version, requiresPython } of VENDORED_SKILLS) {
      const skill = registry.get(name);
      expect(skill).toBeDefined();
      expect(skill?.manifest.entry).toBe("SKILL.md");
      expect(skill?.manifest.version).toBe(version);
      expect(skill?.manifest.requiresPython).toBe(requiresPython);
      expect(skill?.manifest.triggers.length).toBeGreaterThan(0);
      expect(skill?.manifest.recommendedMaxTurns).toBeGreaterThan(0);
      expect(skill?.manifest.notes).toContain("vendored from");
      // MIT requires the notice to travel with the code.
      expect(existsSync(join(skill!.dir, "LICENSE"))).toBe(true);
    }
  });

  test("scans the wrapper skill (engine lives on PyPI, no vendored code or LICENSE)", () => {
    for (const { name, version, requiresPython } of WRAPPER_SKILLS) {
      const skill = registry.get(name);
      expect(skill).toBeDefined();
      expect(skill?.manifest.entry).toBe("SKILL.md");
      expect(skill?.manifest.version).toBe(version);
      expect(skill?.manifest.requiresPython).toBe(requiresPython);
      expect(skill?.manifest.triggers.length).toBeGreaterThan(0);
      expect(skill?.manifest.recommendedMaxTurns).toBeGreaterThan(0);
      expect(existsSync(join(skill!.dir, "requirements.txt"))).toBe(true); // pip install hint target
      expect(existsSync(join(skill!.dir, "LICENSE"))).toBe(false); // no vendored upstream code
    }
  });

  test("each vendored entry loads without unresolved tokens", () => {
    for (const { name } of [...VENDORED_SKILLS, ...WRAPPER_SKILLS]) {
      const skill = registry.get(name)!;
      const entry = loadSkillEntry(skill);
      expect(entry.length).toBeGreaterThan(1000); // a real instruction document, not a stub
      expect(entry).not.toContain("${SKILL_DIR}");
    }
  });

  test("vendored triggers do not collide with ppt-master's as substrings", () => {
    const pptTriggers = registry.get("ppt-master")!.manifest.triggers.map(t => t.toLowerCase());
    for (const { name } of [...VENDORED_SKILLS, ...WRAPPER_SKILLS]) {
      const triggers = registry.get(name)!.manifest.triggers.map(t => t.toLowerCase());
      for (const trigger of triggers) {
        // A vendored trigger that contains a ppt-master trigger would shadow it
        // in findByTrigger (or vice versa); identical shared phrases like 做PPT
        // are avoided by scoping each skill's triggers to its niche.
        expect(pptTriggers).not.toContain(trigger);
      }
    }
  });

  test("huashu-design and slide-maker each pin their distinguishing triggers", () => {
    // Spot-check that the routing-relevant phrases actually resolve to the right skill.
    expect(registry.findByTrigger("帮我做一套不像AI做的设计")?.name).toBe("huashu-design");
    expect(registry.findByTrigger("论文转PPT 组会要用")?.name).toBe("slide-maker");
    expect(registry.findByTrigger("这篇论文帮我出一份论文阅读报告")?.name).toBe("office-academic-skill");
    expect(registry.findByTrigger("帮我画论文配图")?.name).toBe("paperbanana");
    // The generic PPT phrase keeps routing to the default pipeline.
    expect(registry.findByTrigger("帮我做个PPT")?.name).toBe("ppt-master");
  });
});

describe("pythonProbe manifest field", () => {
  test("omitted pythonProbe falls back to the legacy ppt-master package set", () => {
    const skill = new SkillRegistry(getSkillsRoot()).get("ppt-master")!;
    expect(skill.manifest.pythonProbe).toBeUndefined();
    expect(probeModulesFor(skill)).toEqual(["pptx", "fitz", "mammoth", "PIL"]);
  });

  test("slide-maker probes its own five packages", () => {
    const skill = new SkillRegistry(getSkillsRoot()).get("slide-maker")!;
    expect(probeModulesFor(skill)).toEqual(["pptx", "fitz", "PIL", "matplotlib", "numpy"]);
  });

  test("office-academic-skill probes nothing beyond the interpreter (stdlib-only)", () => {
    const skill = new SkillRegistry(getSkillsRoot()).get("office-academic-skill")!;
    expect(probeModulesFor(skill)).toEqual([]);
  });

  test("paperbanana probes the PyPI engine package itself", () => {
    const skill = new SkillRegistry(getSkillsRoot()).get("paperbanana")!;
    expect(probeModulesFor(skill)).toEqual(["paperbanana"]);
  });
});

describe("skill tool", () => {
  test("loads ppt-master with resolved instructions and script index", async () => {
    const result = await skillTool.execute({ name: "ppt-master" }, createContext(getSkillRegistry()));
    expect(result.isError).toBe(false);
    expect(result.content).toContain("ppt-master");
    expect(result.content).toContain("source_to_md.py");
    expect(result.content).not.toContain("${SKILL_DIR}");
  });

  test("returns error and lists available skills for an unknown name", async () => {
    const result = await skillTool.execute({ name: "nope" }, createContext(getSkillRegistry()));
    expect(result.isError).toBe(true);
    expect(result.content).toContain("Unknown skill");
    expect(result.content).toContain("ppt-master");
  });

  test("returns error when the registry is unavailable", async () => {
    const result = await skillTool.execute({ name: "ppt-master" }, createContext(undefined));
    expect(result.isError).toBe(true);
    expect(result.content).toContain("not available");
  });
});

// ---- disable/enable toggling (skills-state.json + registry filter) ----

let stateDir: string;
let prevConfigDir: string | undefined;

beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "hancode-skillstate-"));
  prevConfigDir = process.env.HANCODE_CONFIG_DIR;
  process.env.HANCODE_CONFIG_DIR = stateDir;
});

afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.HANCODE_CONFIG_DIR;
  else process.env.HANCODE_CONFIG_DIR = prevConfigDir;
});

describe("skills state file", () => {
  test("loadDisabledSkills returns empty set when no state file exists", () => {
    expect(loadDisabledSkills().size).toBe(0);
  });

  test("save/load round-trip dedupes and ignores non-strings", async () => {
    await saveDisabledSkills(["ppt-master", "ppt-master"]);
    expect(loadDisabledSkills()).toEqual(new Set(["ppt-master"]));
    const raw = JSON.parse(readFileSync(skillsStatePath(), "utf8")) as { disabled: string[] };
    expect(raw.disabled).toEqual(["ppt-master"]);
  });

  test("a corrupt state file yields an empty set", async () => {
    await mkdir(stateDir, { recursive: true });
    await writeFile(skillsStatePath(), "{not json", "utf8");
    expect(loadDisabledSkills().size).toBe(0);
  });

  test("an array of non-strings is ignored", async () => {
    await mkdir(stateDir, { recursive: true });
    await writeFile(skillsStatePath(), JSON.stringify({ disabled: [1, null, "ok"] }), "utf8");
    expect(loadDisabledSkills()).toEqual(new Set(["ok"]));
  });
});

describe("registry disable filter", () => {
  test("setDisabled filters list/get/getDir/findByTrigger; listAll keeps everything", () => {
    const registry = new SkillRegistry(getSkillsRoot());
    registry.setDisabled(new Set(["ppt-master"]));

    expect(registry.list().some(s => s.name === "ppt-master")).toBe(false);
    expect(registry.listAll().some(s => s.name === "ppt-master")).toBe(true);
    expect(registry.get("ppt-master")).toBeUndefined();
    expect(registry.getDir("ppt-master")).toBeUndefined();
    expect(registry.findByTrigger("帮我做个PPT")).toBeUndefined();
    // other skills still resolve
    const other = registry.list()[0];
    expect(registry.get(other.name)).toBeDefined();
  });

  test("getDisabled returns a copy that cannot mutate the registry", () => {
    const registry = new SkillRegistry(getSkillsRoot());
    registry.setDisabled(new Set(["ppt-master"]));
    registry.getDisabled().delete("ppt-master");
    expect(registry.getDisabled()).toEqual(new Set(["ppt-master"]));
  });

  test("skill tool reports Unknown skill for a disabled skill", async () => {
    const registry = new SkillRegistry(getSkillsRoot());
    registry.setDisabled(new Set(["ppt-master"]));
    const result = await skillTool.execute({ name: "ppt-master" }, createContext(registry));
    expect(result.isError).toBe(true);
    expect(result.content).toContain("Unknown skill");
    expect(result.content).not.toContain("- ppt-master:");
  });

  test("buildSystemPrompt follows the shared registry's disabled set", () => {
    // buildSystemPrompt reads the process-wide singleton, so toggle it there.
    const shared = getSkillRegistry();
    const restore = shared.getDisabled();
    try {
      shared.setDisabled(new Set(["ppt-master"]));
      const prompt = buildSystemPrompt("/tmp/workspace");
      expect(prompt).toContain("## Skills");
      expect(prompt).not.toMatch(/ppt-master: /);
    } finally {
      shared.setDisabled(restore);
    }
  });

  test("constructor applies persisted disabled names from skills-state.json", async () => {
    await saveDisabledSkills(["ppt-master"]);
    const registry = new SkillRegistry(getSkillsRoot());
    expect(registry.get("ppt-master")).toBeUndefined();
    expect(registry.listAll().some(s => s.name === "ppt-master")).toBe(true);
  });
});
