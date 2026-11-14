import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryTool } from "../src/tools/memory";
import { loadMemory } from "../src/memory";
import type { ToolContext, ConfirmationRequest } from "../src/agent/types";
import { testWebConfig } from "./helpers";

// The memory tool reads/writes MEMORY.md under HANCODE_CONFIG_DIR.
let dir: string;
let prevConfigDir: string | undefined;
let confirmations: ConfirmationRequest[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-memorytool-"));
  prevConfigDir = process.env.HANCODE_CONFIG_DIR;
  process.env.HANCODE_CONFIG_DIR = dir;
  confirmations = [];
});

afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.HANCODE_CONFIG_DIR;
  else process.env.HANCODE_CONFIG_DIR = prevConfigDir;
});

async function seedMemory(entries: string[]): Promise<void> {
  await mkdir(join(dir, "memory"), { recursive: true });
  await writeFile(join(dir, "memory", "MEMORY.md"), `# Memory\n\n${entries.map(e => `- ${e}`).join("\n")}\n`, "utf8");
}

function createContext(confirmResponse: boolean): ToolContext {
  return {
    workspaceRoot: dir,
    readState: new Map(),
    confirm: async request => {
      confirmations.push(request);
      return confirmResponse;
    },
    audit: { log: async () => {} },
    signal: new AbortController().signal,
    web: testWebConfig,
    permissionMode: "normal",
    memory: { enabled: true, charLimit: 4_000, reviewEnabled: true },
  };
}

describe("memory tool", () => {
  test("list reports current entries", async () => {
    await seedMemory(["entry one", "entry two"]);
    const result = await memoryTool.execute({ action: "list" }, createContext(true));
    expect(result.isError).toBe(false);
    expect(result.content).toContain("2 entries");
    expect(result.content).toContain("- entry one");
  });

  test("list on empty memory says so", async () => {
    const result = await memoryTool.execute({ action: "list" }, createContext(true));
    expect(result.isError).toBe(false);
    expect(result.content).toContain("empty");
  });

  test("add goes through confirmation and persists", async () => {
    await seedMemory([]);
    const result = await memoryTool.execute({ action: "add", content: "user prefers bun" }, createContext(true));
    expect(result.isError).toBe(false);
    expect(result.content).toContain("+1");
    expect(loadMemory()).toEqual(["user prefers bun"]);
    // the confirmation surfaced the entry content
    expect(confirmations.length).toBe(1);
    expect(confirmations[0].commandText).toBe("user prefers bun");
  });

  test("add denied by the user writes nothing", async () => {
    await seedMemory([]);
    const result = await memoryTool.execute({ action: "add", content: "nope" }, createContext(false));
    expect(result.isError).toBe(true);
    expect(result.content).toContain("denied");
    expect(loadMemory()).toEqual([]);
  });

  test("add without content errors without confirming", async () => {
    const result = await memoryTool.execute({ action: "add" }, createContext(true));
    expect(result.isError).toBe(true);
    expect(confirmations.length).toBe(0);
  });

  test("remove deletes the matching entry after confirmation", async () => {
    await seedMemory(["user prefers bun", "project uses vitest"]);
    const result = await memoryTool.execute({ action: "remove", content: "vitest" }, createContext(true));
    expect(result.isError).toBe(false);
    expect(loadMemory()).toEqual(["user prefers bun"]);
  });

  test("remove with no match errors", async () => {
    await seedMemory(["only entry"]);
    const result = await memoryTool.execute({ action: "remove", content: "nothing" }, createContext(true));
    expect(result.isError).toBe(true);
    expect(result.content).toContain("No memory entry matches");
  });

  test("remove denied by the user keeps the entry", async () => {
    await seedMemory(["keep me"]);
    const result = await memoryTool.execute({ action: "remove", content: "keep" }, createContext(false));
    expect(result.isError).toBe(true);
    expect(loadMemory()).toEqual(["keep me"]);
  });

  test("charLimit from ctx.memory is applied", async () => {
    const ctx = createContext(true);
    ctx.memory = { enabled: true, charLimit: 20, reviewEnabled: true };
    const result = await memoryTool.execute({ action: "add", content: "a".repeat(60) }, ctx);
    expect(result.isError).toBe(false);
    // single over-limit entry survives (limit only trims when >1 entry)
    expect(loadMemory()).toEqual(["a".repeat(60)]);
  });
});
