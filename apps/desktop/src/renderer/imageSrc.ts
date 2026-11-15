import { buildImageProtocolUrl, imageContentTypeFor } from "../shared/imageUrl";

/**
 * Maps a markdown image src to something the chat UI can actually load.
 *
 * The page origin is http://localhost (dev) or file:// (packaged), so local
 * disk paths never resolve natively — workspace images are rewritten to the
 * `hancode-img` protocol served by the main process, which validates each
 * request against the open workspace. http/https/data URLs and already-rewrit-
 * ten protocol URLs pass through untouched.
 *
 * Returns null when the src is empty, not an image, or unresolvable — callers
 * render a muted placeholder instead of a broken <img>.
 */

const WINDOWS_DRIVE = /^[a-zA-Z]:[\\/]/;

export function resolveImageSrc(
  rawSrc: string | undefined,
  workspaceRoot: string | undefined,
): string | null {
  if (!rawSrc) return null;
  const src = rawSrc.trim();
  if (!src) return null;

  // Already usable as-is: remote images, data URLs, our protocol.
  if (/^(?:https?|data|hancode-img):/i.test(src)) return src;

  // file:// URLs: take the (decoded) pathname as an absolute path.
  if (/^file:\/\//i.test(src)) {
    const path = decodeFileUrlPath(src);
    return path ? toProtocolUrl(path) : null;
  }

  // Windows absolute paths written by the model, either slash flavor.
  if (WINDOWS_DRIVE.test(src)) return toProtocolUrl(src);

  // Everything else is treated as workspace-relative. Trailing ?query/#fragment
  // on a relative path is stripped before joining (they are not part of a file
  // path and would break the extension check), as are leading "./" segments.
  if (!workspaceRoot) return null;
  const relative = src
    .replace(/[?#].*$/, "")
    .replace(/^[\\/]+/, "")
    .replace(/^(?:\.\/+)+/, "");
  // No ".." traversal from the renderer side (the main process re-validates anyway).
  if (!relative || relative.split(/[\\/]/).includes("..")) return null;
  return toProtocolUrl(joinForward(workspaceRoot, relative));
}

/** Builds the protocol URL after the extension whitelist passes. */
function toProtocolUrl(absolutePath: string): string | null {
  if (!imageContentTypeFor(absolutePath)) return null;
  return buildImageProtocolUrl(absolutePath);
}

/** `root + "/" + relative` with forward slashes only (browser-safe join). */
function joinForward(root: string, relative: string): string {
  return `${root.replace(/[\\/]+$/, "")}/${relative}`;
}

/** Extracts and percent-decodes a file:// URL pathname; strips the leading slash before a drive letter. */
function decodeFileUrlPath(src: string): string | null {
  try {
    const url = new URL(src);
    // Only empty or "localhost" hosts are meaningful on Windows file URLs.
    if (url.hostname !== "" && url.hostname.toLowerCase() !== "localhost") return null;
    const decoded = decodeURIComponent(url.pathname);
    return decoded.replace(/^\/(?=[a-zA-Z]:[\\/])/, "");
  } catch {
    return null;
  }
}
