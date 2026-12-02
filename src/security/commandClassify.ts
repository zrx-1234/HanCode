/**
 * Intrinsic (blast-radius) classification of a command, independent of path
 * checks. commandPolicy.ts / shellPolicy.ts layer path rules (and the native
 * delete-verb ban) on top of this. Extend the tables here, not there.
 *
 * Tier semantics (super mode auto-approves everything except `system`/`destructive`):
 * - read    : provably read-only; safe to auto-run everywhere (still denied by deny_read).
 * - test    : runs the project test suite; auto-run (test code runs arbitrary code).
 * - write   : workspace-local mutation / build artifacts / global package *install*.
 * - system  : affects the whole machine or is irreversible — always confirm, even in super mode.
 * - unknown : unrecognised — confirms in safe/normal; super mode auto-approves
 *             (path boundaries and deny rules still refuse upstream).
 */

export type CommandClass = "read" | "test" | "write" | "system" | "unknown";

export function baseCommand(command: string): string {
  return command.replace(/\\/g, "/").split("/").pop() ?? command;
}

/** Native file-deletion verbs HanCode never runs (policy steers to delete_file). */
const NATIVE_DELETE_VERBS = new Set(["rm", "rmdir", "del", "erase", "rd"]);
export function isNativeDeleteVerb(command: string): boolean {
  return NATIVE_DELETE_VERBS.has(baseCommand(command).toLowerCase().replace(/\.exe$/, ""));
}

/* --- system verbs (always `system`, regardless of args) --- */
const SYSTEM_VERBS = new Set([
  // Windows disk / filesystem / registry / boot / security
  "diskpart", "format", "fsutil", "mountvol", "subst", "convert", "label", "chkdsk",
  "bcdedit", "bootcfg", "sfc", "dism", "takeown", "icacls", "cacls", "wbadmin",
  "setx", "shutdown", "logoff", "tsdiscon", "regsvr32", "wusa", "msiexec",
  "taskkill", "tskill", "attrib", "cipher", "compact",
  // Unix disk / filesystem / boot
  "dd", "fdisk", "sfdisk", "parted", "gdisk", "mkswap", "swapon", "swapoff", "losetup",
  "mount", "umount", "fsck", "grub-install", "grub-mkconfig", "update-grub",
  // users / groups / auth
  "useradd", "userdel", "usermod", "groupadd", "groupdel", "groupmod", "adduser", "deluser",
  "passwd", "chpasswd", "chage", "visudo",
  // kernel modules / system config
  "modprobe", "insmod", "rmmod", "ldconfig", "sysctl", "update-alternatives", "locale-gen",
  "dpkg-reconfigure",
  // services / init / scheduled tasks
  "systemctl", "service", "telinit", "init", "update-rc.d", "chkconfig", "rc-update",
  "launchctl", "supervisorctl", "crontab", "at",
  // network / firewall
  "iptables", "ip6tables", "nft", "ufw", "firewall-cmd", "arptables",
  // privilege escalation / OS control
  "sudo", "su", "doas", "pkexec", "runuser", "reboot", "poweroff", "halt", "chroot",
]);

const SYSTEM_PREFIXES = ["mkfs."];

/* --- read-only whitelist (decision 1=B) --- */
const READ_VERBS = new Set([
  // files
  "pwd", "ls", "cat", "head", "tail", "wc", "file", "stat", "du",
  "grep", "rg", "diff", "cmp", "cut", "sort", "uniq",
  // stdout-only shell verbs (file writes only happen via redirection, which
  // the shell policy classifies separately)
  "echo", "printf",
  // system / process
  "ps", "pgrep", "uname", "whoami", "id", "groups", "hostname", "date",
  "env", "printenv", "df", "free", "lsblk", "lscpu", "who", "w", "uptime",
  // Windows read-only
  "tasklist", "systeminfo", "driverquery", "ver", "netstat", "nslookup",
  "ping", "tracert", "pathping", "getmac",
]);

/** Verbs that are read-only only when a forbidden flag is absent. */
const CONDITIONAL_READ_VERBS = new Set(["find", "sed"]);

/** Workspace-local mutation verbs: `write` tier (super auto-approves, paths stay workspace-bound). */
const LOCAL_WRITE_VERBS = new Set([
  "mkdir", "touch", "mv", "cp", "ln", "tee", "truncate", "install",
  "chmod", "chown", "chgrp", "sed", // sed without -i is read; with -i it lands here via the flag check
  "zip", "unzip", "gzip", "gunzip", "tar",
]);

const FORBIDDEN_FLAGS: Record<string, string[]> = {
  find: ["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprintf", "-fprint0", "-fls"],
  sed: ["-i", "--in-place"],
};

const TAR_WRITE_FLAGS = ["-x", "--extract", "-c", "--create", "-r", "--append", "-u", "--update"];

/* --- package managers: install -> write, read -> read, uninstall -> system --- */
type VerbSubcommands = Record<string, { install: string[]; read: string[]; uninstall: string[] }>;
const PACKAGE_MANAGERS: VerbSubcommands = {
  npm: { install: ["install", "i", "add"], read: ["list", "ls", "view", "show", "outdated", "search", "root", "prefix", "config"], uninstall: ["uninstall", "un", "remove", "rm", "prune"] },
  pnpm: { install: ["install", "i", "add"], read: ["list", "ls", "outdated", "why"], uninstall: ["uninstall", "remove", "rm"] },
  yarn: { install: ["install", "add"], read: ["list", "outdated", "why"], uninstall: ["remove", "rm"] },
  bun: { install: ["install", "i", "add"], read: ["list", "pm", "outdated"], uninstall: ["remove", "rm"] },
  pip: { install: ["install"], read: ["list", "show", "freeze", "index", "search"], uninstall: ["uninstall"] },
  pip3: { install: ["install"], read: ["list", "show", "freeze"], uninstall: ["uninstall"] },
  gem: { install: ["install"], read: ["list", "search", "outdated"], uninstall: ["uninstall"] },
  cargo: { install: ["install", "add"], read: ["search"], uninstall: ["uninstall", "remove"] },
  composer: { install: ["install", "require"], read: ["show", "outdated", "search"], uninstall: ["remove", "uninstall"] },
  apt: { install: ["install", "upgrade"], read: ["list", "search", "show", "policy"], uninstall: ["remove", "purge", "autoremove", "clean"] },
  "apt-get": { install: ["install", "upgrade", "dist-upgrade"], read: ["list", "search"], uninstall: ["remove", "purge", "autoremove", "clean"] },
  dnf: { install: ["install", "upgrade", "groupinstall"], read: ["list", "search", "info", "repoquery"], uninstall: ["remove", "erase", "autoremove", "clean"] },
  yum: { install: ["install", "update", "groupinstall"], read: ["list", "search", "info"], uninstall: ["remove", "erase", "autoremove", "clean"] },
  zypper: { install: ["install", "in"], read: ["search", "se", "info"], uninstall: ["remove", "rm", "purge"] },
  brew: { install: ["install"], read: ["list", "ls", "info", "search", "outdated"], uninstall: ["uninstall", "remove", "rm"] },
  winget: { install: ["install"], read: ["list", "ls", "search", "show", "export"], uninstall: ["uninstall", "remove"] },
  choco: { install: ["install"], read: ["list", "search", "info", "outdated"], uninstall: ["uninstall"] },
  scoop: { install: ["install"], read: ["list", "search", "info", "status"], uninstall: ["uninstall", "rm"] },
  snap: { install: ["install"], read: ["list", "info", "find"], uninstall: ["remove", "rm"] },
  flatpak: { install: ["install"], read: ["list", "search", "info"], uninstall: ["uninstall", "remove"] },
};

/* Flag-subcommand package managers (pacman, rpm, dpkg). */
function classifyFlagPackageManager(exe: string, args: string[]): CommandClass | undefined {
  const flags = args.filter(arg => arg.startsWith("-"));
  if (exe === "pacman") {
    if (flags.some(f => f.startsWith("-R"))) return "system";
    if (flags.some(f => f.startsWith("-S"))) return "write";
    if (flags.some(f => f.startsWith("-Q"))) return "read";
    return undefined;
  }
  if (exe === "rpm") {
    if (flags.some(f => f.startsWith("-e"))) return "system";
    if (flags.some(f => ["-i", "-U", "-F"].some(p => f.startsWith(p)))) return "write";
    if (flags.some(f => f.startsWith("-q"))) return "read";
    return undefined;
  }
  if (exe === "dpkg") {
    if (flags.some(f => f.startsWith("-r") || f.startsWith("-P"))) return "system";
    if (flags.some(f => f.startsWith("-i"))) return "write";
    if (flags.some(f => f.startsWith("-l") || f.startsWith("-L") || f.startsWith("-s"))) return "read";
    return undefined;
  }
  return undefined;
}

function classifyPackageManager(exe: string, args: string[]): CommandClass | undefined {
  const flagClass = classifyFlagPackageManager(exe, args);
  if (flagClass) return flagClass;
  const table = PACKAGE_MANAGERS[exe];
  if (!table) return undefined;
  const sub = args.find(arg => !arg.startsWith("-"))?.toLowerCase() ?? "";
  if (sub === "") return undefined;
  if (table.install.includes(sub)) return "write";
  if (table.read.includes(sub)) return "read";
  if (table.uninstall.includes(sub)) return "system";
  return undefined;
}

/* --- admin verbs with mixed read/system subcommands --- */
function classifyAdmin(exe: string, args: string[]): CommandClass | undefined {
  const lower = args.map(arg => arg.toLowerCase());
  switch (exe) {
    case "reg": {
      const sub = args[0]?.toLowerCase() ?? "";
      return sub === "query" || sub === "export" ? "read" : "system";
    }
    case "sc":
      return ["query", "qc", "qdescription", "qfailure", "enumdepend"].includes(args[0]?.toLowerCase() ?? "") ? "read" : "system";
    case "net":
      return ["view", "share", "use", "session", "statistics", "config"].includes(args[0]?.toLowerCase() ?? "") ? "read" : "system";
    case "schtasks": {
      if (lower.some(a => ["/create", "/delete", "/change", "/run", "/end", "/f"].includes(a))) return "system";
      return lower.some(a => a === "/query" || a === "/q" || a === "/fo") ? "read" : "system";
    }
    case "route":
      return args[0]?.toLowerCase() === "print" ? "read" : "system";
    case "arp":
      return lower.includes("-d") ? "system" : lower.includes("-a") || lower.includes("-g") ? "read" : "system";
    case "ipconfig": {
      const writes = ["/release", "/renew", "/flushdns", "/registerdns", "/setclassid", "/release6", "/renew6"];
      return lower.some(a => writes.includes(a)) ? "system" : "read";
    }
    case "netsh":
      return "system";
    case "wmic": {
      if (lower.some(a => ["call", "delete", "create", "terminate", "rename"].includes(a))) return "system";
      return lower.some(a => a === "get" || a === "list") ? "read" : "system";
    }
    default:
      return undefined;
  }
}

/* --- git --- */
const GIT_READ = new Set(["status", "diff", "log", "show", "branch", "remote", "rev-parse", "blame", "grep", "ls-files"]);
const GIT_WRITE = new Set(["commit", "checkout", "switch", "reset", "restore", "add", "mv", "tag"]);

function classifyGit(exe: string, args: string[]): CommandClass | undefined {
  if (exe !== "git") return undefined;
  const sub = args[0]?.toLowerCase() ?? "";
  const lower = args.map(arg => arg.toLowerCase());

  if (sub === "config" && (lower.includes("--global") || lower.includes("--system"))) return "system";
  if (sub === "config") return "write"; // repo-local config write
  if (sub === "rm" || sub === "clean") return "system"; // git-internal hard deletes (not trashed)
  if (sub === "reset" && lower.includes("--hard")) return "system";
  if (sub === "stash") {
    const op = args[1]?.toLowerCase() ?? "";
    if (["list", "show"].includes(op)) return "read";
    if (["drop", "clear"].includes(op)) return "system";
    return "write"; // push/pop/apply/branch or bare `git stash`
  }
  if (sub === "branch" && args.some(a => /^-[dDmM]/.test(a))) return "write"; // delete/rename branch
  if (GIT_READ.has(sub)) return "read";
  if (GIT_WRITE.has(sub)) return "write";
  return undefined;
}

/* --- test / build --- */
const TEST_RUNNERS = new Set(["vitest", "jest", "mocha", "pytest", "phpunit", "ava", "jasmine"]);
const BUILD_VERBS = new Set([
  "make", "cmake", "ninja", "meson", "gcc", "g++", "clang", "clang++", "rustc",
  "tsc", "vite", "webpack", "esbuild", "rollup", "parcel", "gradle", "mvn", "sbt",
  "msbuild", "nmake", "turbo", "nx",
]);

function isTestCommand(exe: string, args: string[]): boolean {
  if (TEST_RUNNERS.has(exe)) return true;
  const sub = args[0]?.toLowerCase() ?? "";
  if (exe === "bun" && sub === "test") return true;
  if ((exe === "npm" || exe === "pnpm" || exe === "yarn") && sub === "test") return true;
  if ((exe === "cargo" || exe === "dotnet" || exe === "gradle" || exe === "mvn") && sub === "test") return true;
  if ((exe === "npm" || exe === "pnpm" || exe === "yarn" || exe === "bun") && sub === "run" && args[1]?.toLowerCase() === "test") return true;
  return false;
}

/** Package scripts that only inspect (no artifacts): `run typecheck` / `run check`. */
function isReadScriptCommand(exe: string, args: string[]): boolean {
  const sub = args[0]?.toLowerCase() ?? "";
  if (!(exe === "npm" || exe === "pnpm" || exe === "yarn" || exe === "bun")) return false;
  return sub === "run" && ["typecheck", "check"].includes(args[1]?.toLowerCase() ?? "");
}

/** Go's subcommands span build/test/install/read, so handle them explicitly. */
function classifyGo(args: string[]): CommandClass {
  const sub = args[0]?.toLowerCase() ?? "";
  if (sub === "test") return "test";
  if (["build", "install", "get", "run", "vet", "fmt", "generate", "mod"].includes(sub)) return "write";
  if (["list", "env", "version", "doc", "work"].includes(sub)) return "read";
  if (sub === "clean") return args.includes("-i") ? "system" : "write";
  return "unknown";
}

function isBuildCommand(exe: string, args: string[]): boolean {
  if (BUILD_VERBS.has(exe)) return true;
  const sub = args[0]?.toLowerCase() ?? "";
  if ((exe === "cargo" || exe === "go" || exe === "dotnet" || exe === "gradle" || exe === "mvn") && sub === "build") return true;
  // `run <script>` executes an arbitrary package.json script: workspace-local
  // write tier (test/typecheck/check are read/test and handled above).
  if ((exe === "npm" || exe === "pnpm" || exe === "yarn" || exe === "bun") && sub === "run") return args[1] !== undefined;
  return false;
}

/* --- package runners: classify the wrapped tool (bunx tsc → tsc) --- */
const RUNNER_EXES = new Set(["bunx", "npx", "pnpx"]);
const RUNNER_SUBCOMMANDS: Record<string, string[]> = {
  bun: ["x"],
  npm: ["exec", "x"],
  pnpm: ["dlx"],
  yarn: ["dlx"],
};
/** Runner-only flags we can safely skip when locating the wrapped verb. */
const RUNNER_SELF_FLAGS = new Set(["-y", "--yes", "-s", "--silent", "--no-install", "--install"]);

/**
 * Strips a package-runner wrapper (`bunx`/`npx`/`pnpx`/`bun x`/`npm exec`/
 * `pnpm dlx`/`yarn dlx`) and returns the wrapped exe plus its args. Returns
 * undefined when the wrapped verb cannot be located reliably (e.g. `-p <pkg>`
 * takes a value), so the caller falls back to classifying the runner itself.
 */
function unwrapRunner(exe: string, args: string[]): { exe: string; args: string[] } | undefined {
  let inner: string[] | undefined;
  if (RUNNER_EXES.has(exe)) {
    inner = args;
  } else {
    const subs = RUNNER_SUBCOMMANDS[exe];
    if (subs?.includes(args[0]?.toLowerCase() ?? "")) inner = args.slice(1);
  }
  if (!inner) return undefined;

  let i = 0;
  while (i < inner.length && inner[i].startsWith("-")) {
    if (!RUNNER_SELF_FLAGS.has(inner[i])) return undefined;
    i++;
  }
  const wrapped = inner[i];
  if (!wrapped) return undefined;
  return { exe: baseCommand(wrapped).toLowerCase(), args: inner.slice(i + 1) };
}

/* --- public helpers --- */

/** True if `exe` is a read-whitelisted verb usable with `args` (path relaxation gate). */
export function isReadWhitelisted(command: string, args: string[]): boolean {
  const exe = baseCommand(command).toLowerCase();
  if (exe === "tar") {
    const lower = args.map(arg => arg.toLowerCase());
    const reads = lower.includes("-t") || lower.includes("--list");
    const writes = TAR_WRITE_FLAGS.some(flag => lower.includes(flag));
    return reads && !writes;
  }
  if (READ_VERBS.has(exe) || CONDITIONAL_READ_VERBS.has(exe)) {
    return !hasForbiddenFlag(exe, args);
  }
  return false;
}

/** True when `args` carries a flag that turns a read verb into a writer. */
function hasForbiddenFlag(exe: string, args: string[]): boolean {
  // sed -i accepts -iSUFFIX (e.g. -i.bak): treat any -i… as in-place editing.
  if (exe === "sed") return args.some(arg => arg === "-i" || arg.startsWith("-i") || arg === "--in-place" || arg.startsWith("--in-place"));
  const forbidden = FORBIDDEN_FLAGS[exe] ?? [];
  return args.some(arg => forbidden.includes(arg));
}

/** Classifies the command's intrinsic blast-radius; path rules are layered elsewhere. */
export function classifyCommand(command: string, args: string[]): CommandClass {
  const exe = baseCommand(command).toLowerCase();

  // Package runners may fetch the wrapped package from the registry before
  // running it (comparable to `npm install`, a write-tier op), so the runner
  // form never classifies below `write`; a wrapped system verb stays system.
  const runner = unwrapRunner(exe, args);
  if (runner) {
    const wrapped = classifyCommand(runner.exe, runner.args);
    if (wrapped === "system") return "system";
    return "write";
  }

  const pm = classifyPackageManager(exe, args);
  if (pm) return pm;

  const git = classifyGit(exe, args);
  if (git) return git;

  const admin = classifyAdmin(exe, args);
  if (admin) return admin;

  if (exe === "go") return classifyGo(args);

  if (isTestCommand(exe, args)) return "test";

  if (isReadScriptCommand(exe, args)) return "read";

  if (SYSTEM_VERBS.has(exe) || SYSTEM_PREFIXES.some(prefix => exe.startsWith(prefix))) return "system";

  if (isBuildCommand(exe, args)) return "write";

  // Formatter/fixer flags turn any tool into a workspace writer.
  if (args.some(arg => arg === "--write" || arg === "--fix" || arg === "--fix-type")) return "write";

  if (isReadWhitelisted(command, args)) return "read";

  if (LOCAL_WRITE_VERBS.has(exe)) return "write";

  return "unknown";
}