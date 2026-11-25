import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRulesPath } from "../src/config";
import {
  isDeniedCommand,
  isDeniedRead,
  isDeniedWrite,
  loadRules,
  parseRules,
  seedRulesFile,
} from "../src/security/rules";

let dir: string;
let prevData: string | undefined;
let prevConfig: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-rules-"));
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

describe("parseRules", () => {
  test("parses sections and bullets, ignoring comments and blank lines", () => {
    const rules = parseRules(`# comment
[deny_read]
- C:/Users/me/.ssh
- **/*.pem

[deny_write]
- C:/Windows

[deny_command]
- shutdown
`);
    expect(rules.denyRead).toEqual(["C:/Users/me/.ssh", "**/*.pem"]);
    expect(rules.denyWrite).toEqual(["C:/Windows"]);
    expect(rules.denyCommand).toEqual(["shutdown"]);
  });

  test("accepts heading forms and strips surrounding quotes", () => {
    const rules = parseRules("## [deny_read]\n- \"C:/secret\"\n* /etc/shadow\n");
    expect(rules.denyRead).toEqual(["C:/secret", "/etc/shadow"]);
  });
});

describe("path matching", () => {
  const rules = { denyRead: ["C:/Users/me/.ssh", "**/*.pem"], denyWrite: ["C:/Windows"], denyCommand: [] };

  test("prefix matches the path itself and its subpaths", () => {
    expect(isDeniedRead("C:/Users/me/.ssh", rules)).toBe(true);
    expect(isDeniedRead("C:/Users/me/.ssh/id_rsa", rules)).toBe(true);
    expect(isDeniedRead("C:/Users/me/.sshd/config", rules)).toBe(false);
  });

  test("glob matches nested files", () => {
    expect(isDeniedRead("C:/a/b/foo.pem", rules)).toBe(true);
    expect(isDeniedRead("C:/a/b/foo.txt", rules)).toBe(false);
  });

  test("matching is case-insensitive and handles backslashes", () => {
    expect(isDeniedRead("c:\\users\\me\\.ssh\\id_rsa", rules)).toBe(true);
    expect(isDeniedWrite("c:\\windows\\system32\\x", rules)).toBe(true);
  });

  test("denyRead implies denyWrite", () => {
    expect(isDeniedWrite("C:/Users/me/.ssh/id_rsa", rules)).toBe(true);
  });
});

describe("denyCommand", () => {
  const rules = { denyRead: [], denyWrite: [], denyCommand: ["shutdown", "REG"] };

  test("matches base name case-insensitively, .exe or not", () => {
    expect(isDeniedCommand("C:/Windows/System32/shutdown.exe", rules)).toBe(true);
    expect(isDeniedCommand("reg", rules)).toBe(true);
    expect(isDeniedCommand("reg.exe", rules)).toBe(true);
    expect(isDeniedCommand("notepad", rules)).toBe(false);
  });
});

describe("seedRulesFile + loadRules", () => {
  test("seeds a commented, parseable example on first run", () => {
    seedRulesFile();
    expect(existsSync(getRulesPath())).toBe(true);
    const rules = loadRules();
    expect(rules.denyRead).toEqual([]);
    expect(rules.denyWrite).toEqual([]);
    expect(rules.denyCommand).toEqual([]);
  });

  test("loads persisted entries", async () => {
    await writeFile(getRulesPath(), "[deny_command]\n- shutdown\n- reg\n", "utf8");
    expect(loadRules().denyCommand).toEqual(["shutdown", "reg"]);
  });
});

describe("always-protected paths", () => {
  test("the rules file itself is never writable", () => {
    const empty = { denyRead: [], denyWrite: [], denyCommand: [] };
    expect(isDeniedWrite(getRulesPath(), empty)).toBe(true);
  });
});