import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../src/agent/types";
import { deleteFileTool } from "../src/tools/deleteFile";
import { testWebConfig } from "./helpers";

let root: string;
let dataDir: string;
let prevData: string | undefined;
let prevConfig: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hancode-del-"));
  dataDir = join(root, "data");
  prevData = process.env.HANCODE_DATA_DIR;
  prevConfig = process.env.HANCODE_CONFIG_DIR;
  process.env.HANCODE_DATA_DIR = dataDir;
  process.env.HANCODE_TRASH = "quarantine";
  delete process.env.HANCODE_CONFIG_DIR;
});

afterEach(() => {
  if (prevData === undefined) delete process.env.HANCODE_DATA_DIR;
  else process.env.HANCODE_DATA_DIR = prevData;
  if (prevConfig === undefined) delete process.env.HANCODE_CONFIG_DIR;
  else process.env.HANCODE_CONFIG_DIR = prevConfig;
  delete process.env.HANCODE_TRASH;
});

function makeContext(): ToolContext {
  return {
    workspaceRoot: root,
    readState: new Map(),
    confirm: async () => true,
    audit: { log: async () => {} },
    signal: new AbortController().signal,
    web: testWebConfig,
    permissionMode: "normal",
  };
}

describe("delete_file", () => {
  test("moves a workspace file to quarantine", async () => {
    await writeFile(join(root, "a.txt"), "hello", "utf8");
    const result = await deleteFileTool.execute({ path: "a.txt" }, makeContext());
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("quarantine");
    expect(existsSync(join(root, "a.txt"))).toBe(false);
  });

  test("refuses to delete the workspace root", async () => {
    await expect(deleteFileTool.execute({ path: ".", recursive: true }, makeContext())).rejects.toThrow(
      "workspace root",
    );
  });

  test("refuses a directory without recursive", async () => {
    await mkdir(join(root, "d"));
    await expect(deleteFileTool.execute({ path: "d" }, makeContext())).rejects.toThrow("recursive");
    expect(existsSync(join(root, "d"))).toBe(true);
  });

  test("deletes a directory with recursive", async () => {
    await mkdir(join(root, "d"));
    await writeFile(join(root, "d", "f.txt"), "x", "utf8");
    const result = await deleteFileTool.execute({ path: "d", recursive: true }, makeContext());
    expect(result.isError).toBeUndefined();
    expect(existsSync(join(root, "d"))).toBe(false);
  });

  test("refuses paths outside the workspace", async () => {
    await expect(deleteFileTool.execute({ path: "../outside.txt" }, makeContext())).rejects.toThrow("workspace");
  });
});