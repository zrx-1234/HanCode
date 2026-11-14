import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSkillRegistry, getSkillsRoot, SkillRegistry } from "../src/skills/registry";
import { listSkillScripts, loadSkillEntry } from "../src/skills/loader";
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
