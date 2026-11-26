import { stat } from "node:fs/promises";
import type { HanCodeTool } from "../agent/types";
import { resolveWorkspacePath } from "../security/paths";
import { isAlwaysProtectedWrite } from "../security/rules";
import { moveToTrash } from "../security/trash";
import { deleteFileInput } from "./schemas";

/**
 * Move a workspace file/directory to the Recycle Bin (recoverable). This is the
 * only deletion surface HanCode offers — native `rm`/`del`/`erase`/`rd` are
 * refused by the command policy and steered here.
 */
export const deleteFileTool: HanCodeTool = {
  definition: {
    name: "delete_file",
    description: "Move a workspace file or directory to the Recycle Bin (recoverable). Use this instead of rm/del/erase/rd.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        path: { type: "string", description: "Workspace-relative path to delete." },
        recursive: { type: "boolean", description: "Set true to delete a directory. Defaults to false." },
      },
      required: ["path"],
    },
  },
  async execute(input, ctx) {
    const parsed = deleteFileInput.parse(input);
    const resolved = await resolveWorkspacePath(ctx.workspaceRoot, parsed.path, { mustExist: true, forWrite: true });
    if (resolved.absolutePath === ctx.workspaceRoot) throw new Error("Refusing to delete the workspace root.");
    if (isAlwaysProtectedWrite(resolved.absolutePath)) throw new Error("Refusing to delete a protected file.");

    const s = await stat(resolved.absolutePath);
    if (s.isDirectory() && !parsed.recursive) throw new Error("Refusing to delete a directory without recursive=true.");

    const result = await moveToTrash(resolved.absolutePath);
    if (!result.ok) throw new Error(result.error ?? "Failed to move to Recycle Bin.");

    return {
      content: result.kind === "os-recycle-bin"
        ? `Moved to Recycle Bin: ${resolved.relativePath}`
        : `Moved to HanCode quarantine (original path recorded): ${resolved.relativePath}`,
    };
  },
};