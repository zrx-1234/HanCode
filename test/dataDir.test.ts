import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDataDir, getRulesPath } from "../src/config";

let dir: string;
let prevData: string | undefined;
let prevConfig: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-data-"));
  prevData = process.env.HANCODE_DATA_DIR;
  prevConfig = process.env.HANCODE_CONFIG_DIR;
});

afterEach(() => {
  if (prevData === undefined) delete process.env.HANCODE_DATA_DIR;
  else process.env.HANCODE_DATA_DIR = prevData;
  if (prevConfig === undefined) delete process.env.HANCODE_CONFIG_DIR;
  else process.env.HANCODE_CONFIG_DIR = prevConfig;
});

describe("getDataDir", () => {
  test("prefers HANCODE_DATA_DIR", () => {
    process.env.HANCODE_DATA_DIR = dir;
    delete process.env.HANCODE_CONFIG_DIR;
    expect(getDataDir()).toBe(dir);
  });

  test("falls back to HANCODE_CONFIG_DIR", () => {
    delete process.env.HANCODE_DATA_DIR;
    process.env.HANCODE_CONFIG_DIR = dir;
    expect(getDataDir()).toBe(dir);
  });
});

describe("getRulesPath", () => {
  test("is rules.md under the data dir", () => {
    process.env.HANCODE_DATA_DIR = dir;
    expect(getRulesPath()).toBe(join(dir, "rules.md"));
  });
});