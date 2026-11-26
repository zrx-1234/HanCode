import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandAuditEntry, ToolContext } from "../src/agent/types";
import { buildSystemPrompt } from "../src/agent/prompt";
import { getTools } from "../src/tools/index";
import { bashTool } from "../src/tools/bash";
import { runCommandTool } from "../src/tools/runCommand";
import { testWebConfig } from "./helpers";

let root: string;
let dataDir: string;
let prevData: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hancode-chat-"));
  dataDir = await mkdtemp(join(tmpdir(), "hancode-chat-data-"));
  prevData = process.env.HANCODE_DATA_DIR;
  process.env.HANCODE_DATA_DIR = dataDir;
});

afterEach(() => {
  if (prevData === undefined) delete process.env.HANCODE_DATA_DIR;
  else process.env.HANCODE_DATA_DIR = prevData;
});

function chatContext(overrides: Partial<ToolContext> = {}): ToolContext {
  const entries: CommandAuditEntry[] = [];
  return {
    workspaceRoot: root,
    readState: new Map(),
    confirm: async () => true,
    audit: { log: async entry => void entries.push(entry) },
    signal: new AbortController().signal,
    web: testWebConfig,
    permissionMode: "super",
    mode: "chat",
    dataDir,
    rules: { denyRead: [], denyWrite: [], denyCommand: [] },
    ...overrides,
  };
}

describe("chat mode tool set", () => {
  const webEnabled = { ...testWebConfig, enabled: true };

  test("mutating and screen tools are hidden; read/web/agent tools remain", () => {
    const names = getTools(webEnabled, undefined, "chat").map(tool => tool.definition.name);
    expect(names).not.toContain("edit_file");
    expect(names).not.toContain("write_file");
    expect(names).not.toContain("delete_file");
    expect(names).not.toContain("screenshot");
    for (const expected of ["read_file", "list_files", "search_text", "run_command", "bash", "web_search", "web_fetch", "agent", "skill", "memory"]) {
      expect(names).toContain(expected);
    }
  });

  test("workspace mode keeps the full tool set", () => {
    const names = getTools(webEnabled, undefined, "workspace").map(tool => tool.definition.name);
    for (const expected of ["edit_file", "write_file", "delete_file", "screenshot"]) {
      expect(names).toContain(expected);
    }
  });
});

describe("chat mode command enforcement", () => {
  test("read-only commands run without confirmation", async () => {
    await writeFile(join(root, "a.txt"), "hello", "utf8");
    const result = await runCommandTool.execute({ command: "git", args: ["status"] }, chatContext());
    expect(result.isError).toBe(true); // not a git repo, but NOT a refusal
    expect(result.content).not.toContain("Command refused");
  });

  test("write commands are refused even in super mode", async () => {
    const ctx = chatContext();
    const result = await runCommandTool.execute({ command: "npm", args: ["install"] }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("General chat mode only allows read-only commands");
  });

  test("bash write commands are refused in chat mode", async () => {
    const result = await bashTool.execute({ command: "mkdir newdir" }, chatContext());
    expect(result.isError).toBe(true);
    expect(result.content).toContain("General chat mode only allows read-only commands");
  });

  test("bash read commands run in chat mode", async () => {
    await writeFile(join(root, "a.txt"), "chat content", "utf8");
    const result = await bashTool.execute({ command: `cat ${join(root, "a.txt").replace(/\\/g, "/")}` }, chatContext());
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain("chat content");
  });
});

describe("chat mode system prompt", () => {
  test("describes the read-only mode and workspace escape hatch", () => {
    const prompt = buildSystemPrompt(root, undefined, undefined, "chat");
    expect(prompt).toContain("general chat mode");
    expect(prompt).toContain("read-only");
    expect(prompt).toContain("CANNOT create, edit, or delete files");
  });

  test("workspace prompt keeps workspace rules", () => {
    const prompt = buildSystemPrompt(root, undefined, undefined, "workspace");
    expect(prompt).toContain("Workspace: " + root);
    expect(prompt).toContain("Writes are workspace-only");
    expect(prompt).toContain("delete_file");
  });
});
