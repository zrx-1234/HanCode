import { beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildImageProtocolUrl } from "../apps/desktop/src/shared/imageUrl";
import { serveWorkspaceImage } from "../apps/desktop/src/main/imageProtocol";

// Real temp dirs so realpath/containment/symlink checks exercise the actual FS.
let dir: string;
let outside: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-imgproto-"));
  outside = await mkdtemp(join(tmpdir(), "hancode-imgproto-out-"));
  await writeFile(join(dir, "a.png"), "PNGDATA", "utf8");
  await writeFile(join(dir, "b.txt"), "TEXT", "utf8");
  await mkdir(join(dir, "sub"), { recursive: true });
  await writeFile(join(dir, "sub", "c.jpg"), "JPEGDATA", "utf8");
});

function skipReason(error: unknown): string {
  // Windows without symlink privilege: bun reports EPERM/EACCES.
  return `symlink unavailable (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}); skipping`;
}

describe("serveWorkspaceImage validation", () => {
  test("serves an in-workspace image with its content type", async () => {
    const result = await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "a.png")), dir);
    expect(result.status).toBe(200);
    if (result.status === 200) {
      expect(result.contentType).toBe("image/png");
      expect(result.buffer.toString("utf8")).toBe("PNGDATA");
    }
  });

  test("serves nested images and svg/bmp content types", async () => {
    await writeFile(join(dir, "sub", "d.svg"), "<svg/>", "utf8");
    await writeFile(join(dir, "sub", "e.bmp"), "BMP", "utf8");
    const svg = await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "sub", "d.svg")), dir);
    const bmp = await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "sub", "e.bmp")), dir);
    expect(svg.status).toBe(200);
    if (svg.status === 200) expect(svg.contentType).toBe("image/svg+xml");
    expect(bmp.status).toBe(200);
    if (bmp.status === 200) expect(bmp.contentType).toBe("image/bmp");
  });

  test("404 when no workspace is open, URL is malformed, or file is missing", async () => {
    expect((await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "a.png")), undefined)).status).toBe(404);
    expect((await serveWorkspaceImage("hancode-img://img/", dir)).status).toBe(404);
    expect((await serveWorkspaceImage("hancode-img://evil/E%3A", dir)).status).toBe(404);
    expect((await serveWorkspaceImage("https://example.com/a.png", dir)).status).toBe(404);
    expect((await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "missing.png")), dir)).status).toBe(404);
  });

  test("404 for non-absolute (CWD-relative) paths", async () => {
    // A crafted URL pointing at a relative name must not resolve against the
    // main process working directory.
    const result = await serveWorkspaceImage(buildImageProtocolUrl("relative.png"), dir);
    expect(result.status).toBe(404);
  });

  test("404 for paths outside the workspace", async () => {
    await writeFile(join(outside, "secret.png"), "SECRET", "utf8");
    const result = await serveWorkspaceImage(buildImageProtocolUrl(join(outside, "secret.png")), dir);
    expect(result.status).toBe(404);
  });

  test("415 for non-image extensions even inside the workspace", async () => {
    const result = await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "b.txt")), dir);
    expect(result.status).toBe(415);
  });

  test("413 when the file exceeds the byte cap", async () => {
    const result = await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "a.png")), dir, 4);
    expect(result.status).toBe(413);
  });

  test("symlink escaping the workspace is rejected; in-workspace symlink is served", async () => {
    await writeFile(join(outside, "leak.png"), "LEAK", "utf8");
    await writeFile(join(dir, "sub", "inner.png"), "INNER", "utf8");
    let made = true;
    try {
      await symlink(join(outside, "leak.png"), join(dir, "escape.png"));
      await symlink(join(dir, "sub", "inner.png"), join(dir, "alias.png"));
    } catch (error) {
      made = false;
      console.warn(`[imageProtocol.test] ${skipReason(error)}`);
    }
    if (made) {
      expect((await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "escape.png")), dir)).status).toBe(404);
      const alias = await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "alias.png")), dir);
      expect(alias.status).toBe(200);
      if (alias.status === 200) expect(alias.buffer.toString("utf8")).toBe("INNER");
    }
  });

  test("symlink cannot smuggle a non-image via a whitelisted name", async () => {
    let made = true;
    try {
      await symlink(join(dir, "b.txt"), join(dir, "fake.png"));
    } catch (error) {
      made = false;
      console.warn(`[imageProtocol.test] ${skipReason(error)}`);
    }
    if (made) {
      expect((await serveWorkspaceImage(buildImageProtocolUrl(join(dir, "fake.png")), dir)).status).toBe(415);
    }
  });
});
