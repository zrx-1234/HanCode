import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMemoryChanges, loadMemory, memoryPath, renderMemoryBlock, saveMemory, DEFAULT_MEMORY_CHAR_LIMIT } from "../src/memory";

// Memory lives under HANCODE_CONFIG_DIR; point it at a fresh temp dir per test.
let dir: string;
let prevConfigDir: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-memory-"));
  prevConfigDir = process.env.HANCODE_CONFIG_DIR;
  process.env.HANCODE_CONFIG_DIR = dir;
});

afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.HANCODE_CONFIG_DIR;
  else process.env.HANCODE_CONFIG_DIR = prevConfigDir;
});

/** Seeds a raw MEMORY.md for load-path tests (saveMemory creates the dir itself). */
async function seedMemoryFile(text: string): Promise<void> {
  await mkdir(join(dir, "memory"), { recursive: true });
  await writeFile(join(dir, "memory", "MEMORY.md"), text, "utf8");
}

describe("memory storage", () => {
  test("loadMemory returns [] when the file does not exist", () => {
    expect(loadMemory()).toEqual([]);
  });

  test("save/load round-trip skips headers and non-bullet lines", async () => {
    await seedMemoryFile("# Memory\n\n- uses bun not npm\n- prefers Chinese commit messages\n\na prose line\n");
    expect(loadMemory()).toEqual(["uses bun not npm", "prefers Chinese commit messages"]);
  });

  test("saveMemory writes a canonical file and dedupes", async () => {
    const kept = await saveMemory(["a fact", "a fact", "  ", "another fact"]);
    expect(kept).toEqual(["a fact", "another fact"]);
    expect(loadMemory()).toEqual(["a fact", "another fact"]);
  });

  test("saveMemory with empty list clears the file", async () => {
    await saveMemory(["x"]);
    await saveMemory([]);
    expect(existsSync(memoryPath())).toBe(true);
    expect(loadMemory()).toEqual([]);
  });

  test("char limit drops oldest entries first", async () => {
    const entries = Array.from({ length: 50 }, (_, i) => `entry-${i}-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`);
    const kept = await saveMemory(entries, 400);
    // Newest survive; total rendered text under the limit.
    expect(kept.length).toBeLessThan(50);
    expect(kept[kept.length - 1]).toContain("entry-49");
    const rendered = kept.join("\n");
    expect(rendered.length).toBeLessThanOrEqual(400 + kept.length * 5);
  });

  test("charLimit default constant is sane", () => {
    expect(DEFAULT_MEMORY_CHAR_LIMIT).toBe(4_000);
  });

  test("applyMemoryChanges adds and removes by substring", async () => {
    await saveMemory(["user prefers bun", "project uses vitest"]);
    const result = await applyMemoryChanges(["tests must run with bun test"], ["vitest"]);
    expect(result.removed).toBe(1);
    expect(result.added).toBe(1);
    expect(loadMemory()).toEqual(["user prefers bun", "tests must run with bun test"]);
  });

  test("applyMemoryChanges remove miss reports 0 and adds nothing", async () => {
    await saveMemory(["only entry"]);
    const result = await applyMemoryChanges(["another"], ["no-such-entry"]);
    expect(result.removed).toBe(0);
    expect(result.added).toBe(1);
    expect(loadMemory()).toEqual(["only entry", "another"]);
  });

  test("applyMemoryChanges skips duplicate adds", async () => {
    await saveMemory(["already known"]);
    const result = await applyMemoryChanges(["already known"], []);
    expect(result.added).toBe(0);
    expect(loadMemory()).toEqual(["already known"]);
  });
});

describe("memory render block", () => {
  test("empty memory renders no block", () => {
    expect(renderMemoryBlock([])).toBe("");
  });

  test("entries render inside the memory-context fence with a system note", () => {
    const block = renderMemoryBlock(["fact one", "fact two"]);
    expect(block).toContain("<memory-context>");
    expect(block).toContain("</memory-context>");
    expect(block).toContain("NOT new user input");
    expect(block).toContain("- fact one");
    expect(block).toContain("- fact two");
  });
});

describe("system prompt injection", () => {
  test("buildSystemPrompt embeds memory entries when enabled", async () => {
    await seedMemoryFile("# Memory\n\n- uses bun not npm\n");
    const { buildSystemPrompt } = await import("../src/agent/prompt");
    const prompt = buildSystemPrompt(dir, { enabled: true, charLimit: 4_000, reviewEnabled: true });
    expect(prompt).toContain("uses bun not npm");
    expect(prompt).toContain("memory-context");
    expect(prompt).toContain("`memory` tool");
  });

  test("buildSystemPrompt omits the section when memory is disabled", async () => {
    await seedMemoryFile("# Memory\n\n- uses bun not npm\n");
    const { buildSystemPrompt } = await import("../src/agent/prompt");
    const prompt = buildSystemPrompt(dir, { enabled: false, charLimit: 4_000, reviewEnabled: false });
    expect(prompt).not.toContain("uses bun not npm");
    expect(prompt).not.toContain("memory-context");
  });

  test("buildSystemPrompt omits the section when memory is empty", async () => {
    const { buildSystemPrompt } = await import("../src/agent/prompt");
    const prompt = buildSystemPrompt(dir, { enabled: true, charLimit: 4_000, reviewEnabled: true });
    expect(prompt).not.toContain("memory-context");
  });

  test("buildSystemPrompt without memory arg stays backward compatible", async () => {
    const { buildSystemPrompt } = await import("../src/agent/prompt");
    const prompt = buildSystemPrompt(dir);
    expect(prompt).toContain("You are HanCode");
    expect(prompt).not.toContain("memory-context");
  });
});
