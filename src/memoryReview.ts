import type { MessageParam } from "@anthropic-ai/sdk/resources/messages/messages";
import { applyMemoryChanges, loadMemory } from "./memory";
import type { MemoryConfig } from "./config";

/**
 * Post-task memory review: after a task completes, a single-turn agent call
 * re-reads the task's conversation and decides which durable facts are worth
 * adding to or removing from persistent memory. The prompt rules are adapted
 * from the Hermes agent's background review — the goal is a memory that grows
 * ONLY on grounded facts; a polluted memory misleads every future session.
 */

/** Instruction for the one-shot review model, mirroring Hermes's anti-pollution rules. */
export const REVIEW_INSTRUCTIONS = `Review the task conversation above and the current memory list, and decide which durable facts are worth persisting.

Save only facts GROUNDED in this conversation — a user message or tool result you can point to. In particular:
- Durable project conventions the user stated or confirmed (build commands, branch flow, code style rules).
- User-stated standing preferences marked as general ("always", "from now on", "remember that ...").
- Tool or environment quirks that will recur (a gateway rejecting a parameter, a path that must exist).
Do NOT save:
- One-off task specifics (a file changed this task, a one-off question answered).
- Inferred user traits, skill level, role, or mood — never guess.
- Environment-dependent failures: missing binaries, unconfigured credentials, transient errors that resolved before the task ended. These are not durable rules.
- Anything the workspace's own files (AGENTS.md, README, config) already record — memory carries what the environment does not.
If nothing is worth saving, reply exactly "Nothing to save." and nothing else.

Reply ONLY with a JSON object (no prose, no code fence):
{"add": ["one-line fact", ...], "remove": ["substring of an existing entry", ...]}
Empty arrays when a section has nothing. Keep each "add" a single self-contained line.`;

/** Assembles the review prompt: instructions + current memory + task transcript. */
export function buildReviewPrompt(messages: MessageParam[]): string {
  const entries = loadMemory();
  const memoryList = entries.length ? entries.map(e => `- ${e}`).join("\n") : "(empty)";
  return [
    "Current persistent memory:",
    memoryList,
    "",
    "The task conversation to review follows.",
    "",
    REVIEW_INSTRUCTIONS,
  ].join("\n");
}

/** The conversation transcript the reviewer sees, trimmed of bulk tool output. */
export function buildTranscriptForReview(messages: MessageParam[], maxChars = 24_000): string {
  const parts: string[] = [];
  for (const message of messages) {
    const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
    for (const block of blocks as Array<{ type: string; text?: string; content?: unknown }>) {
      if (block.type === "text" && block.text) parts.push(`${message.role}: ${block.text}`);
      // Tool calls/results are summarised by position only; their bulk rarely
      // contains memorable facts and dominates the char budget.
      if (block.type === "tool_use") parts.push(`${message.role}: [tool call ${(block as { name?: string }).name ?? ""}]`);
      if (block.type === "tool_result") parts.push(`${message.role}: [tool result]`);
    }
  }
  let text = parts.join("\n");
  if (text.length > maxChars) text = `...earlier conversation elided...\n${text.slice(-maxChars)}`;
  return text;
}

export type ReviewOutcome = { added: number; removed: number; nothingToSave: boolean };

/** Parses the reviewer's reply and applies it to memory. Returns what changed. */
export async function applyReviewResult(replyText: string, memoryConfig?: MemoryConfig): Promise<ReviewOutcome> {
  const trimmed = replyText.trim();
  if (!trimmed || /^nothing to save\.?$/i.test(trimmed)) return { added: 0, removed: 0, nothingToSave: true };

  let parsed: { add?: unknown; remove?: unknown };
  const jsonText = stripCodeFence(trimmed);
  try {
    parsed = JSON.parse(jsonText) as { add?: unknown; remove?: unknown };
  } catch {
    return { added: 0, removed: 0, nothingToSave: true }; // malformed reply → save nothing
  }
  const add = Array.isArray(parsed.add) ? parsed.add.filter((x): x is string => typeof x === "string") : [];
  const remove = Array.isArray(parsed.remove) ? parsed.remove.filter((x): x is string => typeof x === "string") : [];
  if (add.length === 0 && remove.length === 0) return { added: 0, removed: 0, nothingToSave: true };

  const { added, removed } = await applyMemoryChanges(add, remove, memoryConfig?.charLimit);
  return { added, removed, nothingToSave: false };
}

function stripCodeFence(text: string): string {
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/m.exec(text);
  return fence ? fence[1] : text;
}
