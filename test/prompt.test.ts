import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSystemPrompt } from "../src/agent/prompt";
import { loadMemory } from "../src/memory";
import type { MemoryConfig } from "../src/config";

// loadMemory reads HANCODE_CONFIG_DIR; point it at a fresh temp dir so the
// prompt tests are independent of the machine's real memory state.
let dir: string;
let prevConfigDir: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-prompt-"));
  prevConfigDir = process.env.HANCODE_CONFIG_DIR;
  process.env.HANCODE_CONFIG_DIR = dir;
});

afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.HANCODE_CONFIG_DIR;
  else process.env.HANCODE_CONFIG_DIR = prevConfigDir;
});

const MEMORY: MemoryConfig = { enabled: true, charLimit: 4000, reviewEnabled: true };

test("default prompt has no inline-image guidance (CLI stays text-only)", () => {
  const prompt = buildSystemPrompt("E:\\ws\\demo");
  expect(prompt).toContain("You are HanCode");
  expect(prompt).not.toContain("Inline images");
  expect(prompt).not.toContain("![short description]");
});

test("ui.inlineImages adds the workspace-relative embed rule", () => {
  const prompt = buildSystemPrompt("E:\\ws\\demo", undefined, { inlineImages: true });
  expect(prompt).toContain("## Inline images");
  expect(prompt).toContain("![short description](workspace-relative-path)");
  expect(prompt).toContain("Never embed base64 data, absolute paths, or file:// URLs");
});

test("memory section and inline-image section coexist", async () => {
  await mkdir(join(dir, "memory"), { recursive: true });
  await writeFile(join(dir, "memory", "MEMORY.md"), "# Memory\n\n- prefers bun over npm\n", "utf8");
  expect(loadMemory()).toEqual(["prefers bun over npm"]);
  const prompt = buildSystemPrompt("E:\\ws\\demo", MEMORY, { inlineImages: true });
  expect(prompt).toContain("## Inline images");
  expect(prompt).toContain("## Persistent memory");
  expect(prompt).toContain("prefers bun over npm");
});

test("memory disabled with ui.inlineImages keeps only the image section", () => {
  const prompt = buildSystemPrompt("E:\\ws\\demo", { ...MEMORY, enabled: false }, { inlineImages: true });
  expect(prompt).toContain("## Inline images");
  expect(prompt).not.toContain("## Persistent memory");
});
