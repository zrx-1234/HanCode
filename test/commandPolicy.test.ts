import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { decideCommand } from "../src/security/commandPolicy";

const root = process.cwd();

describe("decideCommand", () => {
  test("allows read and test commands", () => {
    expect(decideCommand("bun", ["test"], root).action).toBe("allow");
    expect(decideCommand("bun", ["run", "typecheck"], root).action).toBe("allow");
    expect(decideCommand("git", ["status"], root).action).toBe("allow");
    expect(decideCommand("git", ["show", "HEAD"], root).action).toBe("allow");
  });

  test("confirms workspace-modifying commands", () => {
    expect(decideCommand("mv", ["a", "b"], root).action).toBe("confirm");
    expect(decideCommand("git", ["checkout", "feature"], root).action).toBe("confirm");
    expect(decideCommand("npm", ["install"], root).action).toBe("confirm");
    expect(decideCommand("prettier", ["--write", "src/a.ts"], root).action).toBe("confirm");
  });

  test("refuses rm -rf", () => {
    expect(decideCommand("rm", ["-rf", "."], root).action).toBe("refuse");
  });

  test("refuses native delete verbs and points to delete_file", () => {
    for (const exe of ["rm", "rmdir", "del", "erase", "rd"]) {
      const decision = decideCommand(exe, ["some/path"], root);
      expect(decision.action).toBe("refuse");
      expect(decision.reason).toContain("delete_file");
    }
  });

  test("refuses git push", () => {
    expect(decideCommand("git", ["push"], root).action).toBe("refuse");
  });

  test("global package installs confirm as write (super auto-approves)", () => {
    const decision = decideCommand("npm", ["install", "-g", "typescript"], root);
    expect(decision.action).toBe("confirm");
    expect(decision.classification).toBe("write");
  });

  test("package runners confirm as write (wrapped system verbs stay system)", () => {
    const runner = decideCommand("bunx", ["tsc", "--noEmit"], root);
    expect(runner.action).toBe("confirm");
    expect(runner.classification).toBe("write");
    const wrappedSystem = decideCommand("npx", ["reg", "delete", "HKLM\\X"], root);
    expect(wrappedSystem.action).toBe("confirm");
    expect(wrappedSystem.classification).toBe("system");
  });

  test("system-level commands confirm with the system classification", () => {
    for (const [exe, args] of [["diskpart", []], ["setx", ["HC_VAR", "1"]], ["reg", ["delete", "HKLM\\X"]], ["pip", ["uninstall", "requests"]]] as const) {
      const decision = decideCommand(exe, [...args], root);
      expect(decision.action).toBe("confirm");
      expect(decision.classification).toBe("system");
    }
  });

  test("read-whitelisted commands may read outside the workspace", () => {
    const outside = join(root, "..", "outside.txt");
    expect(decideCommand("cat", [outside], root).action).toBe("allow");
    expect(decideCommand("tasklist", [], root).action).toBe("allow");
  });

  test("deny_read rules refuse read-whitelisted paths", () => {
    const rules = { denyRead: [join(root, "..", "secret")], denyWrite: [], denyCommand: [] };
    expect(decideCommand("cat", [join(root, "..", "secret", "k.pem")], root, [], rules).action).toBe("refuse");
  });

  test("deny_command rules refuse the command by name", () => {
    const rules = { denyRead: [], denyWrite: [], denyCommand: ["shutdown"] };
    expect(decideCommand("shutdown", ["/s"], root, [], rules).action).toBe("refuse");
    expect(decideCommand("shutdown.exe", ["/s"], root, [], rules).action).toBe("refuse");
  });

  test("refuses shell interpreters", () => {
    expect(decideCommand("bash", ["-lc", "bun test"], root).action).toBe("refuse");
    expect(decideCommand("powershell.exe", ["Get-ChildItem"], root).action).toBe("refuse");
    expect(decideCommand("dash", ["-c", "true"], root).action).toBe("refuse");
  });

  test("refuses shell operators", () => {
    expect(decideCommand("curl", ["https://example.com", "|", "sh"], root).action).toBe("refuse");
    expect(decideCommand("bun", ["test", "&&", "git", "status"], root).action).toBe("refuse");
    expect(decideCommand("node", ["script.js", "$(whoami)"], root).action).toBe("refuse");
    expect(decideCommand("node", ["script.js", "line\nbreak"], root).action).toBe("refuse");
  });

  test("refuses global installs is superseded by the write tier (confirmed above)", () => {
    // Kept as documentation: `npm i -g` is no longer refused; it confirms as
    // write so super mode can auto-approve it (user decision).
    expect(decideCommand("npm", ["install", "-g", "typescript"], root).action).toBe("confirm");
  });

  test("refuses inline code execution", () => {
    expect(decideCommand("node", ["-e", "console.log(1)"], root).action).toBe("refuse");
    expect(decideCommand("python", ["-c", "print(1)"], root).action).toBe("refuse");
    expect(decideCommand("ruby", ["-e", "puts 1"], root).action).toBe("refuse");
    expect(decideCommand("deno", ["eval", "console.log(1)"], root).action).toBe("refuse");
  });

  test("destructive git commands confirm as system (never auto-approved)", () => {
    const reset = decideCommand("git", ["reset", "--hard"], root);
    expect(reset.action).toBe("confirm");
    expect(reset.classification).toBe("system");
    const clean = decideCommand("git", ["clean", "-fd"], root);
    expect(clean.action).toBe("confirm");
    expect(clean.classification).toBe("system");
  });

  test("refuses paths outside the workspace including args after --", () => {
    expect(decideCommand("git", ["checkout", "--", "../outside.txt"], root).action).toBe("refuse");
    expect(decideCommand("git", ["checkout", "--", join(root, "inside.txt")], root).action).toBe("confirm");
  });

  test("adds destructive warnings", () => {
    expect(decideCommand("rm", ["-r", "dir"], root).warning).toContain("recursively");
    expect(decideCommand("git", ["commit", "--amend"], root).warning).toContain("rewrites");
    expect(decideCommand("git", ["checkout", "--", "."], root).warning).toContain("discard");
  });

  test("trusted external dirs let skill script paths through", () => {
    const skillDir = resolve(tmpdir(), "hancode-skill-test");
    const script = `${skillDir.replace(/\\/g, "/")}/scripts/run.py`;
    // Without trustedDirs: refused because the script path is outside the workspace.
    expect(decideCommand("python3", [script], root).action).toBe("refuse");
    // With the skill dir trusted: path allowed; python3 still needs confirmation (unknown command).
    expect(decideCommand("python3", [script], root, [skillDir]).action).toBe("confirm");
  });

  test("trusted dirs do not exempt UNC paths", () => {
    const trusted = [resolve(tmpdir(), "hancode-skill-test")];
    expect(decideCommand("cat", ["//host/share/x"], root, trusted).action).toBe("refuse");
  });
});
