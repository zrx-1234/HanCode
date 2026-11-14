import type { HanCodeTool, ToolContext, ToolExecutionResult } from "../agent/types";
import { applyMemoryChanges, loadMemory } from "../memory";
import { memoryInput } from "./schemas";
import type { MemoryConfig } from "../config";

export const MEMORY_TOOL_NAME = "memory";

/**
 * Persistent-memory tool: lets the running agent explicitly persist facts the
 * user asks to remember ("记住我用 bun") or forget, and list what is stored.
 * Memory lives outside the workspace (config dir), so every mutating action
 * goes through the confirmation flow exactly like other out-of-workspace
 * writes; "list" is read-only and free. Writes land on disk immediately but the
 * running task's system prompt is a frozen snapshot — new entries apply from
 * the next task.
 */
export const memoryTool: HanCodeTool = {
  definition: {
    name: MEMORY_TOOL_NAME,
    description:
      "Persist or recall durable facts across tasks (project conventions, tool quirks, user-stated preferences like \"remember I use bun\"). Actions: \"list\" shows current entries; \"add\" appends one entry; \"remove\" deletes the entry containing the given text. Memory is injected into every future task, so only store facts worth carrying forward.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["list", "add", "remove"], description: "Memory operation." },
        content: { type: "string", description: "For add: the one-line fact to remember. For remove: a substring identifying the entry." },
      },
      required: ["action"],
    },
  },
  async execute(input, ctx) {
    const parsed = memoryInput.parse(input);
    const memoryConfig = ctx.memory;
    const charLimit = memoryConfig?.charLimit;

    if (parsed.action === "list") {
      const entries = loadMemory();
      return {
        content: entries.length
          ? `Current memory (${entries.length} entries):\n${entries.map(e => `- ${e}`).join("\n")}`
          : "Memory is empty.",
        isError: false,
      };
    }

    if (parsed.action === "add") {
      if (!parsed.content?.trim()) return { content: "Memory add requires content.", isError: true };
      const allowed = await ctx.confirm({
        title: "HanCode memory write confirmation",
        message: `The agent wants to add a persistent memory entry (applies to all future tasks):`,
        commandText: parsed.content,
      });
      if (!allowed) return { content: "Memory write denied by user.", isError: true };
    } else {
      const needle = parsed.content?.trim() ?? "";
      if (needle === "") return { content: "Memory remove requires content (a substring of the entry).", isError: true };
      const existing = loadMemory();
      if (!existing.some(entry => entry.toLowerCase().includes(needle.toLowerCase()))) {
        return { content: `No memory entry matches: ${needle}`, isError: true };
      }
      const allowed = await ctx.confirm({
        title: "HanCode memory write confirmation",
        message: `The agent wants to remove a persistent memory entry:`,
        commandText: existing.find(entry => entry.toLowerCase().includes(needle.toLowerCase())) ?? needle,
      });
      if (!allowed) return { content: "Memory write denied by user.", isError: true };
    }

    const result = await applyMemoryChanges(
      parsed.action === "add" ? [parsed.content ?? ""] : [],
      parsed.action === "remove" ? [parsed.content ?? ""] : [],
      charLimit,
    );
    return {
      content: `Memory updated (+${result.added} / -${result.removed}). Now ${result.entries.length} entries.`,
      isError: false,
    };
  },
};
