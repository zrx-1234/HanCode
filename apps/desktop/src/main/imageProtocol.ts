import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isInsideRoot } from "../../../../src/security/paths";
import { imageContentTypeFor, parseImageProtocolUrl } from "../shared/imageUrl";

/**
 * Workspace image serving for the `hancode-img` protocol, without any electron
 * imports so bun tests can exercise the validation logic directly. The main
 * process wires this into `protocol.handle` (see main/index.ts).
 *
 * Security model: the renderer is untrusted, so every request is validated
 * server-side — the decoded path must be absolute, must realpath-resolve inside
 * the currently open workspace (symlinks that escape are rejected), must have a
 * whitelisted image extension *after* realpath (a symlink cannot swap the ext),
 * and must stay under the byte cap. Only then is the file read and returned.
 */

/** Hard cap so a stray huge file cannot be slurped into memory. */
export const MAX_IMAGE_PROTOCOL_BYTES = 20_000_000;

export type ImageProtocolResult =
  | { status: 200; buffer: Buffer; contentType: string }
  | { status: 404 | 413 | 415; message: string };

/**
 * Serves one `hancode-img` request. `workspaceRoot` is the canonical root of
 * the currently open workspace (already realpath-resolved by loadConfig); when
 * no workspace is open nothing is served.
 */
export async function serveWorkspaceImage(
  rawUrl: string,
  workspaceRoot: string | undefined,
  maxBytes: number = MAX_IMAGE_PROTOCOL_BYTES,
): Promise<ImageProtocolResult> {
  if (!workspaceRoot) return { status: 404, message: "No workspace is open." };
  const decoded = parseImageProtocolUrl(rawUrl);
  if (!decoded) return { status: 404, message: "Unrecognized image URL." };
  // Relative paths would resolve against the main process CWD; require absolute.
  if (!isAbsolute(decoded)) return { status: 404, message: "Image path must be absolute." };
  let real: string;
  try {
    real = await realpath(decoded);
  } catch {
    return { status: 404, message: "Image file not found." };
  }
  if (!isInsideRoot(workspaceRoot, real)) return { status: 404, message: "Path escapes workspace." };
  // Ext check on the real path: a symlink cannot smuggle a non-image through a
  // whitelisted name (and vice versa the content-type always matches the target).
  const contentType = imageContentTypeFor(real);
  if (!contentType) return { status: 415, message: "Unsupported image type." };
  let buffer: Buffer;
  try {
    const info = await stat(real);
    if (!info.isFile()) return { status: 404, message: "Not a regular file." };
    if (info.size > maxBytes) return { status: 413, message: `Image too large (max ${maxBytes} bytes).` };
    buffer = await readFile(real);
  } catch {
    return { status: 404, message: "Image file not found." };
  }
  return { status: 200, buffer, contentType };
}
