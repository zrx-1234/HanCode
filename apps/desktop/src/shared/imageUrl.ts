/**
 * URL shape for the `hancode-img` custom protocol, shared by the main process
 * (protocol handler parses requests) and the renderer (image src resolution
 * builds URLs). Pure string/URL logic only — no node, electron or DOM imports
 * so both build pipelines (rollup main, vite renderer) and bun tests can use it.
 *
 * Shape: `hancode-img://img/<encodeURIComponent(absolutePath)>`
 * - fixed host "img" keeps the scheme standard-compliant (registerSchemesAsPrivileged)
 * - encodeURIComponent makes the path opaque to URL canonicalization (backslashes,
 *   spaces, CJK filenames survive the round-trip untouched)
 */

export const IMAGE_PROTOCOL_SCHEME = "hancode-img";
export const IMAGE_PROTOCOL_HOST = "img";

/** Extensions the protocol serves and the renderer is allowed to embed. */
const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
};

/** Content-type for a path's extension, or undefined when not a displayable image. */
export function imageContentTypeFor(path: string): string | undefined {
  return EXT_TO_CONTENT_TYPE[imageExtensionOf(path)];
}

/** Lowercased extension (with dot) of the final path segment, "" when none. */
export function imageExtensionOf(path: string): string {
  const lastSlash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const name = path.slice(lastSlash + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

/** Builds the protocol URL for an absolute workspace path. */
export function buildImageProtocolUrl(absolutePath: string): string {
  return `${IMAGE_PROTOCOL_SCHEME}://${IMAGE_PROTOCOL_HOST}/${encodeURIComponent(absolutePath)}`;
}

/**
 * Extracts the absolute path from a protocol URL. Returns undefined for wrong
 * scheme/host, an empty path, or malformed percent-encoding.
 */
export function parseImageProtocolUrl(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== `${IMAGE_PROTOCOL_SCHEME}:`) return undefined;
    // Hostnames are lowercased by the URL parser; ours is already lowercase.
    if (url.hostname !== IMAGE_PROTOCOL_HOST) return undefined;
    const encoded = url.pathname.replace(/^\/+/, "");
    if (!encoded) return undefined;
    const decoded = decodeURIComponent(encoded);
    return decoded || undefined;
  } catch {
    return undefined;
  }
}
