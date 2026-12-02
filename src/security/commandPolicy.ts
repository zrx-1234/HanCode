import { isAbsolute, resolve } from "node:path";
import { assertInsideWorkspace, isInsideAnyRoot } from "./paths";
import { classifyCommand, isNativeDeleteVerb, isReadWhitelisted } from "./commandClassify";
import { EMPTY_RULES, isDeniedCommand, isDeniedRead, isDeniedWrite, type GlobalRules } from "./rules";

export type CommandClassification = "read" | "test" | "write" | "system" | "destructive" | "unknown";

export type CommandDecision =
  | { action: "allow"; reason: string; classification: "read" | "test"; warning?: string }
  | { action: "confirm"; reason: string; classification: "write" | "system" | "destructive" | "unknown"; warning?: string }
  | { action: "refuse"; reason: string; classification?: CommandClassification; warning?: string };

const SHELLS = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "csh",
  "tcsh",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
]);
const SHELL_TOKENS = ["|", "&&", "||", ";", "`", "$(", "${", ">", ">>", "<", "<<", "<(", ">(", "\n", "\r"];
const SYSTEM_PATH_MARKERS = [
  "c:\\windows",
  "c:/windows",
  "c:\\program files",
  "c:/program files",
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/system",
];

/**
 * Decides whether an argv-style command may run. Classification tiers (see
 * commandClassify.ts): read/test are allowed; write and unknown need
 * confirmation (super mode auto-approves both); system always requires
 * confirmation, even in super mode. Paths: read-whitelisted verbs may read
 * machine-wide (within the deny_read rules); every other command stays
 * workspace-bound.
 */
export function decideCommand(
  command: string,
  args: string[],
  workspaceRoot: string,
  trustedDirs: string[] = [],
  rules: GlobalRules = EMPTY_RULES,
): CommandDecision {
  const exe = baseCommand(command).toLowerCase();
  const allValues = [command, ...args];
  const warning = getDestructiveWarning(exe, args);
  const readWhitelisted = isReadWhitelisted(command, args);

  if (!command.trim()) return { action: "refuse", reason: "Command cannot be empty.", classification: "unknown" };
  if (isNativeDeleteVerb(command)) return { action: "refuse", reason: "Native delete commands are disabled; use the delete_file tool to move files to the Recycle Bin.", classification: "destructive", warning };
  if (SHELLS.has(exe)) return { action: "refuse", reason: "Shell interpreters are not allowed in MVP.", classification: "unknown", warning };
  if (containsShellSyntax(allValues)) return { action: "refuse", reason: "Shell operators, pipes, redirects, and command substitutions are not allowed.", classification: "unknown", warning };
  if (isDeniedCommand(command, rules)) return { action: "refuse", reason: "Command is banned by the global rules file (rules.md).", classification: "unknown", warning };
  if (isInlineCodeExecution(exe, args)) return { action: "refuse", reason: "Inline code execution is not allowed.", classification: "unknown", warning };
  if (exe === "git" && args[0] === "push") return { action: "refuse", reason: "git push is not allowed in MVP.", classification: "write", warning };
  if ((exe === "curl" || exe === "wget") && looksLikeDownloadAndExecute(args)) return { action: "refuse", reason: "Download-and-execute patterns are not allowed.", classification: "unknown", warning };
  if (touchesUnsafePath(command, args, workspaceRoot, trustedDirs, readWhitelisted, rules)) {
    return { action: "refuse", reason: "Command targets a system path or a path outside the workspace.", classification: "unknown", warning };
  }

  const classification = classifyCommand(command, args);
  if (classification === "system") {
    return { action: "confirm", reason: "This command can affect the whole machine or is irreversible, so it always requires confirmation.", classification: "system", warning };
  }
  if (classification === "read" || classification === "test") {
    return { action: "allow", reason: "Allowed read/test command.", classification, warning };
  }
  if (classification === "write") {
    return { action: "confirm", reason: "This command may modify workspace files or installed packages.", classification: "write", warning };
  }
  return { action: "confirm", reason: "Unknown command requires confirmation.", classification: "unknown", warning };
}

function baseCommand(command: string): string {
  return command.replace(/\\/g, "/").split("/").pop() ?? command;
}

function containsShellSyntax(values: string[]): boolean {
  return values.some(value => SHELL_TOKENS.some(token => value.includes(token)));
}

function touchesUnsafePath(
  command: string,
  args: string[],
  workspaceRoot: string,
  trustedDirs: string[],
  readAllowed: boolean,
  rules: GlobalRules,
): boolean {
  if (isUnsafePathToken(command, workspaceRoot, trustedDirs, readAllowed, rules)) return true;
  return extractPathArgs(baseCommand(command).toLowerCase(), args).some(arg => isUnsafePathToken(arg, workspaceRoot, trustedDirs, readAllowed, rules));
}

function extractPathArgs(exe: string, args: string[]): string[] {
  if (exe === "rmdir" || exe === "mkdir" || exe === "touch" || exe === "cat" || exe === "head" || exe === "tail" || exe === "wc" || exe === "file" || exe === "stat") return extractPositionalArgs(args);
  if (exe === "cp" || exe === "mv") return extractPositionalArgs(args);
  if (exe === "rg" || exe === "grep" || exe === "find") return extractPositionalArgs(args).filter(arg => !looksLikeSearchPattern(arg));
  if (exe === "git") return extractGitPathArgs(args);
  return args.filter(isPathLike);
}

function extractPositionalArgs(args: string[]): string[] {
  const paths: string[] = [];
  let afterDashDash = false;
  for (const arg of args) {
    if (afterDashDash) {
      paths.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDashDash = true;
      continue;
    }
    if (!arg.startsWith("-")) paths.push(arg);
  }
  return paths;
}

function extractGitPathArgs(args: string[]): string[] {
  const subcommand = args[0];
  if (!subcommand || !["checkout", "restore", "reset"].includes(subcommand)) return [];
  const dashDash = args.indexOf("--");
  if (dashDash >= 0) return args.slice(dashDash + 1);
  if (subcommand === "restore") return extractPositionalArgs(args.slice(1));
  return [];
}

function isPathLike(value: string): boolean {
  return value.startsWith(".") || value.startsWith("/") || value.startsWith("\\") || /^[a-zA-Z]:[\\/]/.test(value) || value.includes("/") || value.includes("\\");
}

function isUnsafePathToken(value: string, workspaceRoot: string, trustedDirs: string[], readAllowed: boolean, rules: GlobalRules): boolean {
  if (!isPathLike(value)) return false;
  const lower = value.toLowerCase();
  if (value.startsWith("\\\\") || value.startsWith("//")) return true;

  const candidate = isAbsolute(value) ? resolve(value) : resolve(workspaceRoot, value);
  if (readAllowed) {
    // Read-whitelisted verbs may read anywhere on the machine; only the
    // deny_read rules (and UNC above) are boundaries.
    return isDeniedRead(candidate, rules);
  }
  if (SYSTEM_PATH_MARKERS.some(marker => lower === marker || lower.startsWith(`${marker}/`) || lower.startsWith(`${marker}\\`))) return true;
  try {
    assertInsideWorkspace(workspaceRoot, candidate);
  } catch {
    // Outside the workspace: permit only if inside a trusted external dir
    // (e.g. a bundled skill's scripts directory). System/UNC paths above still refuse.
    if (isInsideAnyRoot(trustedDirs, candidate)) return false;
    return true;
  }
  // Inside the workspace: writes must still respect deny_write rules.
  return isDeniedWrite(candidate, rules);
}

function isInlineCodeExecution(exe: string, args: string[]): boolean {
  if ((exe === "node" || exe === "bun") && args.includes("-e")) return true;
  if ((exe === "python" || exe === "python3" || exe === "py") && args.includes("-c")) return true;
  if ((exe === "perl" || exe === "ruby") && args.includes("-e")) return true;
  if (exe === "php" && args.includes("-r")) return true;
  return exe === "deno" && args[0] === "eval";
}

function looksLikeSearchPattern(value: string): boolean {
  return !isPathLike(value) && !value.startsWith(".");
}

function isRecursiveFlag(arg: string): boolean {
  return arg === "--recursive" || (/^-[^-]/.test(arg) && arg.includes("r"));
}

function isForceFlag(arg: string): boolean {
  return arg === "--force" || (/^-[^-]/.test(arg) && arg.includes("f"));
}

function looksLikeDownloadAndExecute(args: string[]): boolean {
  return args.some(arg => ["sh", "bash", "zsh", "fish", "cmd", "powershell", "pwsh"].includes(baseCommand(arg).toLowerCase()));
}

function getDestructiveWarning(exe: string, args: string[]): string | undefined {
  if (exe === "rm") {
    if (args.some(isRecursiveFlag) && args.some(isForceFlag)) return "This command recursively and forcibly removes files.";
    if (args.some(isRecursiveFlag)) return "This command recursively removes files.";
    if (args.some(isForceFlag)) return "This command forcibly removes files.";
  }
  if (exe === "git" && args[0] === "commit" && args.includes("--amend")) return "This command rewrites the last commit.";
  if (exe === "git" && args[0] === "commit" && args.includes("--no-verify")) return "This command skips configured commit hooks.";
  if (exe === "git" && ["checkout", "restore"].includes(args[0] ?? "") && args.includes("--") && args.slice(args.indexOf("--") + 1).length > 0) {
    return "This command may discard working tree changes for the selected paths.";
  }
  return undefined;
}
