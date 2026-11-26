import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getConfigPath, getRulesPath } from "../config";
import { matchesGlob } from "../utils/glob";

/**
 * Global rules file: a user-maintained allowlist of paths HanCode must not
 * read, paths it must not modify, and commands it must not run. The file lives
 * at `getDataDir()/rules.md`, is seeded once with a commented example, and is
 * never written or modified by HanCode afterwards (including here — the only
 * write is the first-run seed).
 */

export type GlobalRules = {
  /** Path prefixes/globs HanCode may not read. Also imply write denial. */
  denyRead: string[];
  /** Path prefixes/globs HanCode may not write/delete. */
  denyWrite: string[];
  /** Executable base names HanCode may not run. */
  denyCommand: string[];
};

const EMPTY_RULES: GlobalRules = { denyRead: [], denyWrite: [], denyCommand: [] };
export { EMPTY_RULES };

const SECTION_KEY: Record<"deny_read" | "deny_write" | "deny_command", keyof GlobalRules> = {
  deny_read: "denyRead",
  deny_write: "denyWrite",
  deny_command: "denyCommand",
};

/** Loads the persisted rules; a missing or unreadable file yields empty rules. */
export function loadRules(): GlobalRules {
  const path = getRulesPath();
  if (!existsSync(path)) return { ...EMPTY_RULES };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { ...EMPTY_RULES };
  }
  return parseRules(text);
}

/** Parses the rules markdown into a structured object (also used by tests). */
export function parseRules(text: string): GlobalRules {
  const rules: GlobalRules = { denyRead: [], denyWrite: [], denyCommand: [] };
  let section: keyof GlobalRules | undefined;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;

    // Section markers may be bare `[deny_x]` or under a `##` heading.
    const header = line.match(/^#*\s*\[(deny_read|deny_write|deny_command)\]/i);
    if (header) {
      section = SECTION_KEY[header[1].toLowerCase() as "deny_read" | "deny_write" | "deny_command"];
      continue;
    }

    // Non-header comment.
    if (line.startsWith("#")) continue;

    if (!section) continue;
    const entry = line.replace(/^[-*+]\s+/, "").replace(/^["']|["']$/g, "").trim();
    if (entry) rules[section].push(entry);
  }

  return rules;
}

/** Creates the rules file with a commented example the first time it is missing. */
export function seedRulesFile(): void {
  const path = getRulesPath();
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, RULES_TEMPLATE, "utf8");
}

/** True when `absPath` may not be read (deny_read rules). */
export function isDeniedRead(absPath: string, rules: GlobalRules): boolean {
  return rules.denyRead.some(entry => matchesPathEntry(entry, absPath));
}

/**
 * True when `absPath` may not be written/deleted. deny_read entries imply write
 * denial, and the rules/config files themselves are always write-protected so
 * HanCode can never modify them.
 */
export function isDeniedWrite(absPath: string, rules: GlobalRules): boolean {
  if (isAlwaysProtectedWrite(absPath)) return true;
  return rules.denyWrite.some(entry => matchesPathEntry(entry, absPath))
    || rules.denyRead.some(entry => matchesPathEntry(entry, absPath));
}

/** True when `command` is banned by name (deny_command rules). */
export function isDeniedCommand(command: string, rules: GlobalRules): boolean {
  const name = normalizeExe(command);
  return rules.denyCommand.some(entry => normalizeExe(entry.trim()) === name);
}

/** Absolute paths that HanCode never writes to, regardless of the rules file. */
export function isAlwaysProtectedWrite(absPath: string): boolean {
  return samePath(absPath, getRulesPath()) || samePath(absPath, getConfigPath());
}

/* --- internals --- */

const GLOB_META = /[*?[]/;

/** Entry may be a glob (`**\/*.pem`) or a bare prefix (`C:\Users\Me\.ssh`). */
function matchesPathEntry(entry: string, candidate: string): boolean {
  const normalized = entry.trim().replace(/\\/g, "/").replace(/^["']|["']$/g, "");
  if (normalized === "") return false;
  const path = candidate.replace(/\\/g, "/").toLowerCase();
  const pattern = normalized.toLowerCase();

  if (GLOB_META.test(pattern)) return matchesGlob(path, pattern);

  const prefix = pattern.replace(/\/+$/, "");
  if (prefix === "") return false;
  return path === prefix || path.startsWith(`${prefix}/`);
}

function baseCommand(command: string): string {
  return command.replace(/\\/g, "/").split("/").pop() ?? command;
}

/** Lowercases a base name and strips the `.exe` suffix so `shutdown.exe` == `shutdown`. */
function normalizeExe(name: string): string {
  const lower = baseCommand(name).toLowerCase();
  return lower.endsWith(".exe") ? lower.slice(0, -4) : lower;
}

/** Case-insensitive lexical comparison of two absolute paths. */
function samePath(a: string, b: string): boolean {
  return resolve(a).toLowerCase() === resolve(b).toLowerCase();
}

const RULES_TEMPLATE = `# HanCode 全局规则
# 本文件由你手动维护；HanCode 永远只读它，不会写入或修改。
# 一行一条规则，支持路径前缀和 glob（* 任意字符、** 任意层目录），不区分大小写。
# 以 # 开头的行是注释。规则在下次任务生效。
# （Windows 路径用反斜杠或正斜杠都可以，例如 C:\\Users\\Me\\.ssh 或 C:/Users/Me/.ssh）

[deny_read]
# 禁止读取的路径：read_file / list_files / search_text / 只读命令都会拒绝这些路径。
# 这些路径同时也会被禁止修改。
# 示例：
# - C:/Users/Me/.ssh
# - C:/Users/Me/.aws
# - **/*.pem

[deny_write]
# 禁止修改/删除的路径：write_file / edit_file / delete_file / 写命令都会拒绝。
# 示例：
# - C:/Windows
# - C:/Program Files

[deny_command]
# 禁止执行的命令（按程序名匹配，不区分大小写）。
# 示例：
# - reg
# - shutdown
`;