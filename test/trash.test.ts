import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moveToTrash, quarantine } from "../src/security/trash";

let dir: string;
let prevData: string | undefined;
let prevConfig: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-trash-"));
  prevData = process.env.HANCODE_DATA_DIR;
  prevConfig = process.env.HANCODE_CONFIG_DIR;
  process.env.HANCODE_DATA_DIR = dir;
  delete process.env.HANCODE_CONFIG_DIR;
});

afterEach(() => {
  if (prevData === undefined) delete process.env.HANCODE_DATA_DIR;
  else process.env.HANCODE_DATA_DIR = prevData;
  if (prevConfig === undefined) delete process.env.HANCODE_CONFIG_DIR;
  else process.env.HANCODE_CONFIG_DIR = prevConfig;
});

describe("moveToTrash", () => {
  test("a missing path is a failed result", async () => {
    const result = await moveToTrash(join(dir, "nope.txt"));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("does not exist");
  });

  test("uses the OS recycle bin when the platform tool succeeds", async () => {
    const file = join(dir, "a.txt");
    await writeFile(file, "hello", "utf8");
    const result = await moveToTrash(file, { platform: "win32", spawnExit: async () => 0 });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("os-recycle-bin");
    expect(result.location).toBe(file);
  });

  test("falls back to quarantine when the OS tool fails", async () => {
    const file = join(dir, "a.txt");
    await writeFile(file, "hello", "utf8");
    const result = await moveToTrash(file, { platform: "win32", spawnExit: async () => 1 });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("hancode-quarantine");
    expect(existsSync(file)).toBe(false);
    expect(existsSync(result.location)).toBe(true);
    expect(existsSync(`${result.location}.meta.json`)).toBe(true);
  });
});

describe("quarantine", () => {
  test("moves a file and records original-path metadata", async () => {
    const file = join(dir, "secret.txt");
    await writeFile(file, "data", "utf8");
    const result = await quarantine(file);
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("hancode-quarantine");
    expect(existsSync(file)).toBe(false);
    expect(existsSync(result.location)).toBe(true);
    const meta = JSON.parse(await readFile(`${result.location}.meta.json`, "utf8"));
    expect(meta.original).toBe(file);
  });

  test("moves a directory recursively", async () => {
    const sub = join(dir, "somedir");
    await mkdir(sub);
    await writeFile(join(sub, "f.txt"), "x", "utf8");
    const result = await quarantine(sub);
    expect(result.ok).toBe(true);
    expect(existsSync(sub)).toBe(false);
    expect(existsSync(join(result.location, "f.txt"))).toBe(true);
  });
});