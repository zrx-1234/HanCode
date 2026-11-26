import type { HanCodeTool } from "../agent/types";
import { limitOutput } from "../security/outputLimit";
import { isInsideRoot, resolveReadPath } from "../security/paths";
import { matchesGlob } from "../utils/glob";
import { walkFiles } from "../utils/walk";
import { listFilesInput } from "./schemas";

export const listFilesTool: HanCodeTool = {
  definition: {
    name: "list_files",
    description: "List files using a glob-like pattern. Reads are machine-wide: the base path may be workspace-relative or absolute (except paths denied by the global rules file). Use this to discover relevant files before reading them.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        path: { type: "string", description: "Directory to search from: workspace-relative or absolute. Defaults to ." },
        pattern: { type: "string", description: "Glob pattern such as **/* or src/**/*.ts. Defaults to **/*." },
        max_results: { type: "integer", description: "Maximum number of files to return. Defaults to 200." },
      },
      required: [],
    },
  },
  async execute(input, ctx) {
    const parsed = listFilesInput.parse(input);
    const base = await resolveReadPath(ctx.workspaceRoot, parsed.path ?? ".", ctx.rules);
    const pattern = parsed.pattern ?? "**/*";
    const maxResults = parsed.max_results ?? 200;
    const results: string[] = [];

    // Outside the workspace the walk root is the base directory itself; the
    // returned paths are then absolute so read_file can find them again.
    const insideWorkspace = isInsideRoot(ctx.workspaceRoot, base.absolutePath);
    const walkRoot = insideWorkspace ? ctx.workspaceRoot : base.absolutePath;

    for await (const file of walkFiles(walkRoot, base.absolutePath)) {
      if (matchesGlob(file.relativePath, pattern) || matchesGlob(file.relativePath.split("/").pop() ?? file.relativePath, pattern)) {
        results.push(insideWorkspace ? file.relativePath : file.absolutePath.replace(/\\/g, "/"));
        if (results.length >= maxResults) break;
      }
    }

    results.sort();
    const suffix = results.length >= maxResults ? `\n[truncated at ${maxResults} results]` : "";
    return { content: limitOutput(results.join("\n") + suffix) };
  },
};