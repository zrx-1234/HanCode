import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { resolveReadPath, resolveWritePath } from "../src/security/paths";
import type { GlobalRules } from "../src/security/rules";

async function tempWorkspace(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "hancode-paths-"));
}

describe("resolveReadPath", () => {
  test("resolves relative paths inside the base root", async () => {
    const root = await tempWorkspace();
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "a.ts"), "export {};", "utf8");

    const resolved = await resolveReadPath(root, "src/a.ts");
    expect(resolved.absolutePath).toBe(resolve(root, "src/a.ts"));
    expect(resolved.relativePath).toBe("src/a.ts");
    expect(resolved.insideBase).toBe(true);
  });

  test("allows reading outside the base root (machine-wide reads)", async () => {
    const root = await tempWorkspace();
    const outsideRoot = await tempWorkspace();
    await writeFile(join(outsideRoot, "note.txt"), "x", "utf8");

    const resolved = await resolveReadPath(root, join(outsideRoot, "note.txt"));
    expect(resolved.insideBase).toBe(false);
    // Outside the base root the display path is the absolute path.
    expect(resolved.relativePath).toBe(join(outsideRoot, "note.txt").replace(/\\/g, "/"));
  });

  test("rejects paths denied by deny_read rules", async () => {
    const root = await tempWorkspace();
    await writeFile(join(root, "secret.pem"), "x", "utf8");
    const rules: GlobalRules = { denyRead: ["**/*.pem"], denyWrite: [], denyCommand: [] };

    await expect(resolveReadPath(root, "secret.pem", rules)).rejects.toThrow("denied by the global rules");
  });

  test("rejects url-like and UNC paths", async () => {
    const root = await tempWorkspace();
    await expect(resolveReadPath(root, "https://example.com/a.txt")).rejects.toThrow("URL-like");
    await expect(resolveReadPath(root, "\\\\host\\share\\a.txt")).rejects.toThrow("UNC");
  });

  test("rejects missing paths", async () => {
    const root = await tempWorkspace();
    await expect(resolveReadPath(root, "missing.txt")).rejects.toThrow("does not exist");
  });
});

describe("resolveWritePath", () => {
  test("resolves a new workspace file", async () => {
    const root = await tempWorkspace();
    const resolved = await resolveWritePath(root, "src/new.ts");
    expect(resolved.absolutePath).toBe(resolve(root, "src/new.ts"));
    expect(resolved.relativePath).toBe("src/new.ts");
  });

  test("rejects traversal outside the workspace", async () => {
    const root = await tempWorkspace();
    await expect(resolveWritePath(root, "../secret.txt")).rejects.toThrow("escapes workspace");
  });

  test("rejects absolute paths outside the workspace", async () => {
    const root = await tempWorkspace();
    const outside = resolve(root, "..", "outside.txt");
    await expect(resolveWritePath(root, outside)).rejects.toThrow("escapes workspace");
  });

  test("rejects paths denied by deny_write rules", async () => {
    const root = await tempWorkspace();
    await mkdir(join(root, "locked"));
    const rules: GlobalRules = { denyRead: [], denyWrite: [join(root, "locked")], denyCommand: [] };

    await expect(resolveWritePath(root, "locked/a.txt", {}, rules)).rejects.toThrow("denied by the global rules");
  });

  test("deny_read implies deny_write", async () => {
    const root = await tempWorkspace();
    const rules: GlobalRules = { denyRead: [join(root, "keys")], denyWrite: [], denyCommand: [] };

    await expect(resolveWritePath(root, "keys/a.key", {}, rules)).rejects.toThrow("denied by the global rules");
  });

  test("rejects url-like paths", async () => {
    const root = await tempWorkspace();
    await expect(resolveWritePath(root, "https://example.com/a.txt")).rejects.toThrow("URL-like");
  });
});
