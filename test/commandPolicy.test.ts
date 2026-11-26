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

  test("refuses global installs", () => {
    expect(decideCommand("npm", ["install", "-g", "typescript"], root).action).toBe("refuse");
  });

  test("refuses inline code execution", () => {
    expect(decideCommand("node", ["-e", "console.log(1)"], root).action).toBe("refuse");
    expect(decideCommand("python", ["-c", "print(1)"], root).action).toBe("refuse");
    expect(decideCommand("ruby", ["-e", "puts 1"], root).action).toBe("refuse");
    expect(decideCommand("deno", ["eval", "console.log(1)"], root).action).toBe("refuse");
  });

  test("refuses destructive git commands", () => {
    expect(decideCommand("git", ["reset", "--hard"], root).action).toBe("refuse");
    expect(decideCommand("git", ["clean", "-fd"], root).action).toBe("refuse");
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

  test("trusted dirs do not exempt system paths or UNC paths", () => {
    const trusted = [resolve(tmpdir(), "hancode-skill-test")];
    expect(decideCommand("cat", ["/etc/passwd"], root, trusted).action).toBe("refuse");
    expect(decideCommand("cat", ["//host/share/x"], root, trusted).action).toBe("refuse");
  });
});
