import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMemory } from "../src/memory";
import { applyReviewResult, buildReviewPrompt, buildTranscriptForReview, REVIEW_INSTRUCTIONS } from "../src/memoryReview";
import type { MessageParam } from "@anthropic-ai/sdk/resources/messages/messages";

let dir: string;
let prevConfigDir: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-review-"));
  prevConfigDir = process.env.HANCODE_CONFIG_DIR;
  process.env.HANCODE_CONFIG_DIR = dir;
});

afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.HANCODE_CONFIG_DIR;
  else process.env.HANCODE_CONFIG_DIR = prevConfigDir;
});

async function seedMemory(entries: string[]): Promise<void> {
  await mkdir(join(dir, "memory"), { recursive: true });
  await writeFile(join(dir, "memory", "MEMORY.md"), `# Memory\n\n${entries.map(e => `- ${e}`).join("\n")}\n`, "utf8");
}

describe("review prompt construction", () => {
  test("prompt includes current memory and the anti-pollution rules", async () => {
    await seedMemory(["user prefers bun"]);
    const prompt = buildReviewPrompt([]);
    expect(prompt).toContain("user prefers bun");
    expect(prompt).toContain(REVIEW_INSTRUCTIONS);
    // the Hermes-derived hygiene rules are present verbatim
    expect(prompt).toContain("GROUNDED in this conversation");
    expect(prompt).toContain("Do NOT save");
    expect(prompt).toContain("never guess");
  });

  test("empty memory renders as (empty)", () => {
    const prompt = buildReviewPrompt([]);
    expect(prompt).toContain("(empty)");
  });
});

describe("transcript building", () => {
  test("text blocks keep their role prefix; tool blocks are summarised", () => {
    const messages: MessageParam[] = [
      { role: "user", content: "fix the login bug" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "read_file", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "file contents here" }] },
    ];
    const transcript = buildTranscriptForReview(messages);
    expect(transcript).toContain("user: fix the login bug");
    expect(transcript).toContain("[tool call read_file]");
    expect(transcript).toContain("[tool result]");
    // bulk tool output is not carried into the review
    expect(transcript).not.toContain("file contents here");
  });

  test("long transcript is tail-truncated", () => {
    const messages: MessageParam[] = [
      { role: "user", content: "x".repeat(40_000) },
      { role: "user", content: "the tail matters" },
    ];
    const transcript = buildTranscriptForReview(messages, 200);
    expect(transcript).toContain("the tail matters");
    expect(transcript.length).toBeLessThan(400);
  });
});

describe("review result application", () => {
  test("Nothing to save changes nothing", async () => {
    await seedMemory(["existing fact"]);
    const outcome = await applyReviewResult("Nothing to save.");
    expect(outcome).toEqual({ added: 0, removed: 0, nothingToSave: true });
    expect(loadMemory()).toEqual(["existing fact"]);
  });

  test("a JSON reply adds and removes entries", async () => {
    await seedMemory(["user prefers bun", "stale entry about vitest"]);
    const outcome = await applyReviewResult('{"add": ["project uses bun test"], "remove": ["vitest"]}');
    expect(outcome.added).toBe(1);
    expect(outcome.removed).toBe(1);
    expect(outcome.nothingToSave).toBe(false);
    expect(loadMemory()).toEqual(["user prefers bun", "project uses bun test"]);
  });

  test("a fenced JSON reply is accepted", async () => {
    await seedMemory([]);
    const outcome = await applyReviewResult('```json\n{"add": ["a fact"]}\n```');
    expect(outcome.added).toBe(1);
    expect(loadMemory()).toEqual(["a fact"]);
  });

  test("a malformed reply saves nothing", async () => {
    await seedMemory(["existing fact"]);
    const outcome = await applyReviewResult("I think you should remember: everything!");
    expect(outcome.nothingToSave).toBe(true);
    expect(loadMemory()).toEqual(["existing fact"]);
  });

  test("non-string members of add are ignored", async () => {
    await seedMemory([]);
    const outcome = await applyReviewResult('{"add": ["ok", 42, null]}');
    expect(outcome.added).toBe(1);
    expect(loadMemory()).toEqual(["ok"]);
  });

  test("charLimit from memory config is respected", async () => {
    await seedMemory([]);
    const longFact = "y".repeat(500);
    const outcome = await applyReviewResult(JSON.stringify({ add: [longFact] }), { enabled: true, charLimit: 100, reviewEnabled: true });
    expect(outcome.added).toBe(1);
    // the single over-limit entry survives (limit drops oldest only when >1)
    expect(loadMemory()).toEqual([longFact]);
  });
});
