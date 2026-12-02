import { describe, expect, test } from "bun:test";
import { classifyCommand, isNativeDeleteVerb } from "../src/security/commandClassify";

describe("isNativeDeleteVerb", () => {
  test("detects native delete verbs", () => {
    expect(isNativeDeleteVerb("rm")).toBe(true);
    expect(isNativeDeleteVerb("rmdir")).toBe(true);
    expect(isNativeDeleteVerb("del")).toBe(true);
    expect(isNativeDeleteVerb("C:/Windows/System32/rm.exe")).toBe(true);
    expect(isNativeDeleteVerb("cat")).toBe(false);
    expect(isNativeDeleteVerb("git")).toBe(false);
  });
});

describe("classifyCommand package managers", () => {
  test("install is write (including global)", () => {
    expect(classifyCommand("npm", ["install", "lodash"])).toBe("write");
    expect(classifyCommand("npm", ["i", "-g", "typescript"])).toBe("write");
    expect(classifyCommand("pip", ["install", "requests"])).toBe("write");
    expect(classifyCommand("apt", ["install", "vim"])).toBe("write");
    expect(classifyCommand("pacman", ["-S", "vim"])).toBe("write");
  });

  test("read is read", () => {
    expect(classifyCommand("npm", ["list"])).toBe("read");
    expect(classifyCommand("pip", ["list"])).toBe("read");
    expect(classifyCommand("apt", ["list", "--installed"])).toBe("read");
    expect(classifyCommand("dpkg", ["-l"])).toBe("read");
  });

  test("uninstall is system", () => {
    expect(classifyCommand("npm", ["uninstall", "lodash"])).toBe("system");
    expect(classifyCommand("pip", ["uninstall", "requests"])).toBe("system");
    expect(classifyCommand("apt", ["remove", "vim"])).toBe("system");
    expect(classifyCommand("pacman", ["-R", "vim"])).toBe("system");
  });
});

describe("classifyCommand system verbs", () => {
  test("flat system verbs are always system", () => {
    expect(classifyCommand("diskpart", [])).toBe("system");
    expect(classifyCommand("shutdown", ["/s"])).toBe("system");
    expect(classifyCommand("dd", ["if=/dev/zero", "of=/dev/sda"])).toBe("system");
    expect(classifyCommand("sudo", ["rm", "x"])).toBe("system");
  });

  test("admin read subcommands are read", () => {
    expect(classifyCommand("reg", ["query", "HKLM\\SOFTWARE"])).toBe("read");
    expect(classifyCommand("sc", ["query"])).toBe("read");
    expect(classifyCommand("schtasks", ["/query"])).toBe("read");
    expect(classifyCommand("ipconfig", ["/all"])).toBe("read");
  });

  test("admin write subcommands are system", () => {
    expect(classifyCommand("reg", ["delete", "HKLM\\SOFTWARE"])).toBe("system");
    expect(classifyCommand("net", ["user", "bob", "pa55"])).toBe("system");
    expect(classifyCommand("schtasks", ["/create"])).toBe("system");
    expect(classifyCommand("ipconfig", ["/release"])).toBe("system");
  });
});

describe("classifyCommand read whitelist + anti-bypass", () => {
  test("read-only verbs are read", () => {
    expect(classifyCommand("cat", ["/etc/hosts"])).toBe("read");
    expect(classifyCommand("tasklist", [])).toBe("read");
    expect(classifyCommand("ps", ["aux"])).toBe("read");
    expect(classifyCommand("find", ["src", "-name", "*.ts"])).toBe("read");
    expect(classifyCommand("echo", ["TYPECHECK_OK"])).toBe("read");
    expect(classifyCommand("printf", ["%s", "ok"])).toBe("read");
  });

  test("forbidden flags demote a read verb", () => {
    expect(classifyCommand("find", ["src", "-delete"])).not.toBe("read");
    expect(classifyCommand("find", ["src", "-exec", "rm", "{}"])).not.toBe("read");
    expect(classifyCommand("sed", ["-i", "x", "y"])).not.toBe("read");
    expect(classifyCommand("sed", ["-i.bak", "x", "y"])).not.toBe("read");
    expect(classifyCommand("tar", ["-x", "a.tar"])).not.toBe("read");
    expect(classifyCommand("tar", ["-t", "a.tar"])).toBe("read");
  });

  test("script interpreters are never read-whitelisted", () => {
    expect(classifyCommand("awk", ["{print $1}"])).toBe("unknown");
    expect(classifyCommand("python", ["-c", "print(1)"])).toBe("unknown");
    expect(classifyCommand("node", ["-e", "1+1"])).toBe("unknown");
  });
});

describe("classifyCommand git", () => {
  test("read / write / system split", () => {
    expect(classifyCommand("git", ["status"])).toBe("read");
    expect(classifyCommand("git", ["diff"])).toBe("read");
    expect(classifyCommand("git", ["commit", "-m", "x"])).toBe("write");
    expect(classifyCommand("git", ["config", "user.name", "x"])).toBe("write");
  });

  test("global config and hard deletes are system", () => {
    expect(classifyCommand("git", ["config", "--global", "user.name", "x"])).toBe("system");
    expect(classifyCommand("git", ["config", "--system", "x"])).toBe("system");
    expect(classifyCommand("git", ["rm", "file"])).toBe("system");
    expect(classifyCommand("git", ["clean", "-f"])).toBe("system");
    expect(classifyCommand("git", ["reset", "--hard"])).toBe("system");
  });

  test("stash list is read, stash drop is system", () => {
    expect(classifyCommand("git", ["stash", "list"])).toBe("read");
    expect(classifyCommand("git", ["stash", "drop"])).toBe("system");
  });
});

describe("classifyCommand test / build", () => {
  test("test runners are test", () => {
    expect(classifyCommand("bun", ["test"])).toBe("test");
    expect(classifyCommand("npm", ["test"])).toBe("test");
    expect(classifyCommand("npm", ["run", "test"])).toBe("test");
    expect(classifyCommand("cargo", ["test"])).toBe("test");
  });

  test("build tools are write", () => {
    expect(classifyCommand("make", [])).toBe("write");
    expect(classifyCommand("cargo", ["build"])).toBe("write");
    expect(classifyCommand("npm", ["run", "build"])).toBe("write");
    expect(classifyCommand("tsc", [])).toBe("write");
  });

  test("unrecognised commands are unknown", () => {
    expect(classifyCommand("frobnicate", ["--all"])).toBe("unknown");
  });
});

describe("classifyCommand package runners", () => {
  test("runner-wrapped verbs classify at least write", () => {
    expect(classifyCommand("bunx", ["tsc", "--noEmit"])).toBe("write");
    expect(classifyCommand("npx", ["tsc", "--noEmit", "--strict"])).toBe("write");
    expect(classifyCommand("npx", ["-y", "tsc"])).toBe("write");
    expect(classifyCommand("pnpx", ["tsc"])).toBe("write");
    expect(classifyCommand("bun", ["x", "tsc"])).toBe("write");
    expect(classifyCommand("npm", ["exec", "tsc"])).toBe("write");
    expect(classifyCommand("pnpm", ["dlx", "tsc"])).toBe("write");
    expect(classifyCommand("yarn", ["dlx", "tsc"])).toBe("write");
    // The wrapped verb is unrecognised, but a runner may still fetch and run
    // a package from the registry: write, not unknown.
    expect(classifyCommand("bunx", ["some-tool", "--flag"])).toBe("write");
  });

  test("wrapped system verbs stay system through the runner", () => {
    expect(classifyCommand("npx", ["reg", "delete", "HKLM\\X"])).toBe("system");
    expect(classifyCommand("bunx", ["shutdown", "/s"])).toBe("system");
  });

  test("ambiguous runner flags fall back to unknown", () => {
    // `-p <pkg>` consumes a value, so the wrapped verb cannot be located.
    expect(classifyCommand("npx", ["-p", "typescript", "tsc"])).toBe("unknown");
    expect(classifyCommand("bunx", ["--bun", "vite", "dev"])).toBe("unknown");
  });
});