import { describe, expect, test } from "bun:test";
import { buildImageProtocolUrl, imageExtensionOf, imageContentTypeFor, parseImageProtocolUrl } from "../apps/desktop/src/shared/imageUrl";
import { resolveImageSrc } from "../apps/desktop/src/renderer/imageSrc";

const ROOT = "E:\\ws\\demo";

describe("shared imageUrl helpers", () => {
  test("build/parse round-trips plain, spaced and CJK paths", () => {
    for (const path of ["E:/ws/demo/chart.png", "E:\\ws\\demo\\my chart.png", "E:/ws/demo/图表/销售.png"]) {
      expect(parseImageProtocolUrl(buildImageProtocolUrl(path))).toBe(path);
    }
  });

  test("parse rejects wrong scheme, wrong host, empty and malformed percent-encoding", () => {
    expect(parseImageProtocolUrl("https://img/E%3A%2Fws")).toBeUndefined();
    expect(parseImageProtocolUrl("hancode-img://evil/E%3A%2Fws%2Fa.png")).toBeUndefined();
    expect(parseImageProtocolUrl("hancode-img://img/")).toBeUndefined();
    expect(parseImageProtocolUrl("hancode-img://img/E%")).toBeUndefined();
    expect(parseImageProtocolUrl("not a url")).toBeUndefined();
  });

  test("extension/content-type lookup handles case, dotfiles and both separators", () => {
    expect(imageContentTypeFor("a/b/c.PNG")).toBe("image/png");
    expect(imageContentTypeFor("a\\b\\chart.svg")).toBe("image/svg+xml");
    expect(imageContentTypeFor("a/b/x.txt")).toBeUndefined();
    expect(imageContentTypeFor("a/b/.png")).toBeUndefined(); // dotfile, not an ext
    expect(imageExtensionOf("dir/sub/img.jpeg")).toBe(".jpeg");
    expect(imageExtensionOf("noext")).toBe("");
  });
});

describe("resolveImageSrc", () => {
  test("passes http/https/data and protocol URLs through untouched", () => {
    for (const src of ["http://x/y.png", "https://x/y.png", "data:image/png;base64,AAAA", buildImageProtocolUrl("E:/ws/demo/a.png")]) {
      expect(resolveImageSrc(src, ROOT)).toBe(src);
    }
  });

  test("resolves workspace-relative paths (the prompt's canonical form)", () => {
    expect(resolveImageSrc(".hancode/charts/revenue.png", ROOT)).toBe(buildImageProtocolUrl("E:\\ws\\demo/.hancode/charts/revenue.png"));
    expect(resolveImageSrc("./img.png", ROOT)).toBe(buildImageProtocolUrl("E:\\ws\\demo/img.png"));
    expect(resolveImageSrc("charts/fig1.png", "E:/ws/demo")).toBe(buildImageProtocolUrl("E:/ws/demo/charts/fig1.png"));
    // Trailing query/fragment fragments are not part of the file path.
    expect(resolveImageSrc("a.png?raw=1", ROOT)).toBe(buildImageProtocolUrl("E:\\ws\\demo/a.png"));
  });

  test("resolves Windows absolute paths in both slash flavors", () => {
    expect(resolveImageSrc("E:\\ws\\demo\\img.png", ROOT)).toBe(buildImageProtocolUrl("E:\\ws\\demo\\img.png"));
    expect(resolveImageSrc("E:/ws/demo/img.png", ROOT)).toBe(buildImageProtocolUrl("E:/ws/demo/img.png"));
  });

  test("resolves file:// URLs including percent-encoded spaces", () => {
    expect(resolveImageSrc("file:///E:/ws/demo/img.png", ROOT)).toBe(buildImageProtocolUrl("E:/ws/demo/img.png"));
    expect(resolveImageSrc("file:///E:/ws/demo/my%20chart.png", ROOT)).toBe(buildImageProtocolUrl("E:/ws/demo/my chart.png"));
    expect(resolveImageSrc("file://localhost/E:/ws/demo/img.png", ROOT)).toBe(buildImageProtocolUrl("E:/ws/demo/img.png"));
    expect(resolveImageSrc("file://otherserver/E:/img.png", ROOT)).toBeNull();
  });

  test("returns null for non-image extensions, traversal, empties and missing workspace", () => {
    expect(resolveImageSrc("notes/report.txt", ROOT)).toBeNull();
    expect(resolveImageSrc("E:/ws/x.exe", ROOT)).toBeNull();
    expect(resolveImageSrc("../outside/escape.png", ROOT)).toBeNull();
    expect(resolveImageSrc("a/../../escape.png", ROOT)).toBeNull();
    expect(resolveImageSrc(undefined, ROOT)).toBeNull();
    expect(resolveImageSrc("   ", ROOT)).toBeNull();
    expect(resolveImageSrc("rel/img.png", undefined)).toBeNull();
  });

  test("keeps leading-dot scratch dirs while rejecting traversal segments", () => {
    expect(resolveImageSrc(".hancode/tmp/diagram.svg", ROOT)).toBe(buildImageProtocolUrl("E:\\ws\\demo/.hancode/tmp/diagram.svg"));
    expect(resolveImageSrc(".hancode/../../escape.png", ROOT)).toBeNull();
  });
});
