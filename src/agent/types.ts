import type Anthropic from "@anthropic-ai/sdk";
import type { ImageBlockParam, MessageParam, TextBlockParam } from "@anthropic-ai/sdk/resources/messages/messages";
import type { MemoryConfig, WebConfig } from "../config";
import type { SkillRegistry } from "../skills/registry";
import type { GlobalRules } from "../security/rules";

/**
 * Run mode: "workspace" = a directory was selected (writes allowed inside it);
 * "chat" = general assistant without a workspace (read-only, no file writes).
 */
export type AgentMode = "chat" | "workspace";

export type ReadState = {
  relativePath: string;
  mtimeMs: number;
  sha256: string;
  fullyRead: boolean;
};

export type UsageTotals = {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
};

export type AgentSession = {
  messages: MessageParam[];
  readState: Map<string, ReadState>;
  usage: UsageTotals;
};

export function createAgentSession(): AgentSession {
  return {
    messages: [],
    readState: new Map(),
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
  };
}

export type ConfirmationRequest = {
  title: string;
  message: string;
  command?: string[];
  commandText?: string;
};

export type AuditLogger = {
  log(entry: CommandAuditEntry): Promise<void>;
};

export type CommandAuditEntry = {
  time: string;
  command: string;
  args: string[];
  commandText?: string;
  cwd: string;
  decision: "allow" | "confirm" | "refuse" | "deny";
  reason: string;
  warning?: string;
  exitCode?: number | null;
  durationMs?: number;
  timedOut?: boolean;
  aborted?: boolean;
  stdoutBytes?: number;
  stderrBytes?: number;
  outputPath?: string;
};

export type AgentEvent =
  | { type: "run.started"; taskId: string; workspaceRoot: string; model: string }
  | { type: "turn.started"; taskId: string; turn: number }
  | { type: "thinking.started"; taskId: string }
  | { type: "thinking.delta"; taskId: string; text: string }
  | { type: "thinking.finished"; taskId: string }
  | { type: "output.delta"; taskId: string; text: string }
  | { type: "tool.started"; taskId: string; toolUseId: string; name: string; input: unknown }
  | { type: "tool.finished"; taskId: string; toolUseId: string; name: string; isError: boolean; contentPreview: string }
  | { type: "confirmation.requested"; taskId: string; confirmationId: string; request: ConfirmationRequest }
  | { type: "confirmation.resolved"; taskId: string; confirmationId: string; allowed: boolean }
  | { type: "usage.updated"; taskId: string; taskUsage: UsageTotals; sessionUsage: UsageTotals }
  | { type: "context.compacted"; taskId: string; removedMessages: number; keptMessages: number }
  | { type: "run.refused"; taskId: string }
  | { type: "run.max_turns"; taskId: string; maxTurns: number }
  | { type: "run.stopped"; taskId: string }
  | { type: "run.error"; taskId: string; message: string }
  | { type: "memory.updated"; taskId: string; added: number; removed: number }
  | { type: "run.completed"; taskId: string };

export type AgentEventSink = (event: AgentEvent) => void | Promise<void>;

export type PermissionMode = "safe" | "normal" | "super";

export type SubAgentConfig = {
  id?: string;
  prompt: string;
  max_turns?: number;
  effort?: "auto" | "low" | "medium" | "high" | "xhigh" | "max";
  model?: string;
};

export type SubAgentResult = {
  id: string;
  success: boolean;
  output?: string;
  error?: string;
  usage: UsageTotals;
};

export type ToolContext = {
  workspaceRoot: string;
  readState: Map<string, ReadState>;
  confirm: (request: ConfirmationRequest) => Promise<boolean>;
  audit: AuditLogger;
  signal: AbortSignal;
  web: WebConfig;
  permissionMode: PermissionMode;
  /** Run mode; defaults to "workspace" when absent (e.g. in older tests). */
  mode?: AgentMode;
  /** User-level data dir: audit/history base in chat mode, trash quarantine root. */
  dataDir?: string;
  /** Global rules snapshot (deny_read/deny_write/deny_command), frozen per task. */
  rules?: GlobalRules;
  /** If set, restricts which tools are visible/executable in this context. */
  allowedTools?: string[];
  /** Factory for spawning sub-agents. Present in normal runs; tests may omit. */
  runSubAgent?: (config: SubAgentConfig) => Promise<SubAgentResult>;
  /** Skill registry; lets the `skill` tool load bundled workflow guides. */
  skills?: SkillRegistry;
  /** External directories (e.g. bundled skill dirs) trusted for script execution. */
  trustedDirs?: string[];
  /** Persistent-memory settings; absent disables memory-tool charLimit tuning. */
  memory?: MemoryConfig;
};

/**
 * Content returned by a tool: plain text, or text/image content blocks for
 * multimodal results (the API's tool_result.content accepts only these kinds).
 */
export type ToolResultContent = string | Array<TextBlockParam | ImageBlockParam>;

export type ToolExecutionResult = {
  content: ToolResultContent;
  isError?: boolean;
};

export type HanCodeTool = {
  definition: Anthropic.Tool;
  execute(input: unknown, ctx: ToolContext): Promise<ToolExecutionResult>;
};
