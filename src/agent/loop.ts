import Anthropic from "@anthropic-ai/sdk";
import type { ContentBlockParam, MessageParam, ToolResultBlockParam, ToolUseBlock } from "@anthropic-ai/sdk/resources/messages/messages";
import type { EffortConfig, MemoryConfig, WebConfig } from "../config";
import { getDataDir } from "../config";
import { JsonlAuditLogger } from "../security/auditLog";
import { confirmInTerminal } from "../security/confirmation";
import { loadRules } from "../security/rules";
import { executeTool, getAllToolNames, getToolDefinitions } from "../tools/index";
import { MEMORY_TOOL_NAME } from "../tools/memory";
import { getSkillRegistry } from "../skills/registry";
import { buildCompactionMessages, compactedContextMessage, DEFAULT_COMPACTION_THRESHOLD_TOKENS, estimateContextTokens, planCompaction } from "./compaction";
import { addUsage, createUsageTotals, mergeUsage } from "./usage";
import { buildThinkingParam } from "./thinking";
import type { ThinkingMode } from "./thinking";
import { createAgentSession } from "./types";
import type { AgentEvent, AgentEventSink, AgentMode, AgentSession, ConfirmationRequest, PermissionMode, SubAgentConfig, SubAgentResult, ToolContext, ToolResultContent, UsageTotals } from "./types";

/**
 * Model/runtime settings that can change *while* a run is in flight. The agent
 * loop consults the callback once per turn, so config edits (or a permission
 * mode switch) apply from the next API request without waiting for the task
 * to finish. Fields left undefined fall back to the static run options.
 */
export type LiveSettings = {
  model?: string;
  apiKey?: string;
  baseURL?: string;
  effort?: EffortConfig;
  thinkingMode?: ThinkingMode;
  vision?: { model: string; baseURL: string; apiKey: string } | undefined;
  permissionMode?: PermissionMode;
};

const RECENT_TOOL_CALL_WINDOW = 20;
const REPEATED_TOOL_CALL_LIMIT = 1;

/** Options for running an agent. */
export type RunAgentOptions = {
  /** Plain text, or content blocks (text + image) for multimodal user input. */
  prompt: string | ContentBlockParam[];
  workspaceRoot: string;
  /**
   * Run mode: "chat" = general assistant without a workspace (read-only tools,
   * history/audit under the data dir); "workspace" (default) = writes allowed
   * inside workspaceRoot.
   */
  mode?: AgentMode;
  /** User-level data dir override; defaults to getDataDir(). */
  dataDir?: string;
  apiKey: string;
  model: string;
  baseURL: string;
  maxTurns: number;
  effort: EffortConfig;
  /** Selection of the `thinking` parameter syntax; defaults to "auto" (endpoint-based). */
  thinkingMode?: ThinkingMode;
  /**
   * Vision (multimodal) model settings: requests whose conversation contains
   * image blocks are routed to this model/baseURL; text-only requests keep
   * using the main model. Omit to send everything to the main model.
   */
  vision?: { model: string; baseURL: string; apiKey: string };
  /**
   * Callback consulted once per turn for settings that may change mid-run
   * (model switch, config hot-reload, permission mode change). Omit to keep
   * using the static values captured at task start.
   */
  liveSettings?: () => LiveSettings;
  /** Persistent-memory settings; controls the memory tool's availability. */
  memory?: MemoryConfig;
  web: WebConfig;
  system: string;
  taskId?: string;
  signal?: AbortSignal;
  session?: AgentSession;
  confirm?: (request: ConfirmationRequest) => Promise<boolean>;
  emit?: AgentEventSink;
  permissionMode?: PermissionMode;
  allowedTools?: string[];
  /** Context size (tokens) that triggers automatic compaction; 0 disables it. */
  compactionThresholdTokens?: number;
};

/**
 * Core agent execution loop.
 *
 * High-level flow:
 * 1. Initialise the API client, session, message history, tool context, etc.
 * 2. Append the user prompt to the message list and emit "run.started".
 * 3. Enter a loop of at most `maxTurns` turns.
 * 4. Each turn:
 *    a. Check if the run was cancelled externally (`signal.aborted`).
 *    b. Compact the context when the estimated context size passes the
 *       configured threshold (older history → model-generated summary).
 *    c. When we hit 80 % of the turn limit, inject a system reminder so the
 *       model knows to wrap up soon.
 *    d. Emit "turn.started" so the UI knows a new turn began.
 *    e. Stream a request to the Anthropic API, forwarding text and thinking
 *       deltas to the outside world in real time.
 *    f. Once the stream finishes, accumulate token usage for this run and the
 *       overall session.
 *    g. If the model refused to answer (`stop_reason === "refusal"`), end.
 *    h. If the response contains no `tool_use` blocks, the model gave a final
 *       answer — emit "run.completed" and return.
 *    i. Otherwise execute each requested tool:
 *       - Detect repeated identical tool calls inside a sliding window and
 *         reject them to prevent loops.
 *       - Call `executeTool()` to perform the actual work.
 *       - Collect every result as a `tool_result` block.
 *    j. Push all `tool_result` blocks back into the message history as a
 *       single `user` message so the model can reason over them next turn.
 * 5. If the loop exhausts `maxTurns` without finishing, emit "run.max_turns".
 * 6. Error handling: cancellation emits "run.stopped"; anything else emits
 *    "run.error" and re-throws.
 */
export async function runAgent(options: RunAgentOptions): Promise<void> {
  // Generate a unique task id when the caller didn't supply one.
  const taskId = options.taskId ?? `task-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  // Set up the Anthropic API clients. Settings may change mid-run (config
  // hot-reload, model switch, permission mode change), so each turn resolves
  // the effective values via resolveSettings() and clients are cached per
  // baseURL+apiKey pair — a new client is only constructed when the endpoint
  // or credentials actually change.
  const clients = new Map<string, Anthropic>();

  /** Effective settings for the current turn (live values override static options). */
  function resolveSettings() {
    const live = options.liveSettings?.();
    return {
      apiKey: live?.apiKey ?? options.apiKey,
      model: live?.model ?? options.model,
      baseURL: live?.baseURL ?? options.baseURL,
      effort: live?.effort ?? options.effort,
      thinkingMode: live?.thinkingMode ?? options.thinkingMode,
      vision: live?.vision !== undefined ? live.vision : options.vision,
      permissionMode: live?.permissionMode ?? options.permissionMode,
    };
  }

  function getClient(baseURL: string, apiKey: string): Anthropic {
    const cacheKey = `${baseURL}\n${apiKey}`;
    let client = clients.get(cacheKey);
    if (!client) {
      client = new Anthropic({ apiKey: apiKey || undefined, baseURL });
      clients.set(cacheKey, client);
    }
    return client;
  }

  // Cancellation: prefer the caller's signal, otherwise create our own.
  const controller = new AbortController();
  const signal = options.signal ?? controller.signal;

  // Re-use an existing session or create a fresh one, then grab its message history.
  const session = options.session ?? createAgentSession();
  const messages = session.messages;

  // Remember how many messages existed before this run so we can roll back on error.
  const turnStart = messages.length;

  // Token-usage counters for this run and for the whole session.
  const runUsage = createUsageTotals();

  // Sliding window of recent tool-call signatures used to detect duplicate calls.
  const recentToolCallSignatures: string[] = [];

  // Tracks whether we already warned the model that it is nearing the turn limit.
  let softLimitWarningSent = false;

  // Tracks whether we are currently receiving a thinking stream so we can emit
  // the "thinking.started" event exactly once per stream.
  let thinkingStarted = false;

  // Context-size estimate from the last API response; drives compaction.
  let contextEstimateTokens = 0;

  // Whether compaction already rewrote the history this run (also guards the
  // first-turn rollback below, which relies on message positions).
  let compactedThisRun = false;

  // Build the context object that every tool executor receives (workspace path,
  // confirmation callback, audit logger, abort signal, etc.). The memory tool is
  // only offered when the memory feature is enabled. The mode picks the tool
  // set (chat = read-only) and where audit output lands; the global rules are
  // loaded once per task so user edits apply from the next task.
  const mode = options.mode ?? "workspace";
  const dataDir = options.dataDir ?? getDataDir();
  const rules = loadRules();
  const memoryEnabled = options.memory?.enabled !== false;
  const allToolNames = getAllToolNames(options.web, mode).filter(name => memoryEnabled || name !== MEMORY_TOOL_NAME);
  const allowedTools = options.allowedTools?.filter(name => memoryEnabled || name !== MEMORY_TOOL_NAME)
    ?? allToolNames;
  const ctx: ToolContext = {
    workspaceRoot: options.workspaceRoot,
    readState: session.readState,
    confirm: options.confirm ?? confirmInTerminal,
    audit: new JsonlAuditLogger(mode === "chat" ? dataDir : options.workspaceRoot),
    signal,
    web: options.web,
    permissionMode: options.permissionMode ?? "normal",
    mode,
    dataDir,
    rules,
    allowedTools,
    runSubAgent,
    skills: getSkillRegistry(),
    trustedDirs: getSkillRegistry().list().map(skill => skill.dir),
    memory: memoryEnabled ? options.memory : undefined,
  };

  // Factory used by the agent tool to spawn concurrent sub-agents.
  async function runSubAgent(config: SubAgentConfig): Promise<SubAgentResult> {
    const subId = config.id ?? `sub-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const subTaskId = `${taskId}/${subId}`;
    // Sub-agents start with a fresh message history to avoid inheriting the
    // parent's (potentially very long) conversation. The main agent is expected
    // to write a self-contained prompt for each sub-agent. We still share a copy
    // of readState so edit_file staleness checks remain consistent.
    const subSession: AgentSession = {
      messages: [],
      readState: new Map(session.readState),
      usage: createUsageTotals(),
    };

    const outputParts: string[] = [];
    const subEmit: AgentEventSink = event => {
      if (event.type === "output.delta") outputParts.push(event.text);
      return options.emit?.(event);
    };

    const childController = new AbortController();
    const onParentAbort = () => childController.abort();
    if (signal.aborted) {
      childController.abort();
    } else {
      signal.addEventListener("abort", onParentAbort);
    }

    let completed = false;
    let errorMessage: string | undefined;

    try {
      await runAgent({
        prompt: config.prompt,
        workspaceRoot: options.workspaceRoot,
        mode,
        dataDir,
        apiKey: options.apiKey,
        model: config.model ?? options.model,
        baseURL: options.baseURL,
        maxTurns: config.max_turns ?? options.maxTurns,
        effort: config.effort ?? options.effort,
        thinkingMode: options.thinkingMode,
        vision: options.vision,
        compactionThresholdTokens: options.compactionThresholdTokens,
        web: options.web,
        system: options.system,
        taskId: subTaskId,
        signal: childController.signal,
        session: subSession,
        confirm: options.confirm ?? confirmInTerminal,
        emit: subEmit,
        permissionMode: options.permissionMode,
        allowedTools: allowedTools.filter(name => name !== "agent"),
        memory: options.memory,
        // Sub-agents inherit the parent's live settings; an explicit model
        // override for the sub-agent always wins over live changes.
        liveSettings: options.liveSettings
          ? () => {
              const live = options.liveSettings!();
              return config.model ? { ...live, model: config.model } : live;
            }
          : undefined,
      });
      completed = true;
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      signal.removeEventListener("abort", onParentAbort);
      mergeUsage(session.usage, subSession.usage);
    }

    return {
      id: subId,
      success: completed,
      output: completed ? outputParts.join("") : undefined,
      error: completed ? undefined : errorMessage,
      usage: subSession.usage,
    };
  }

  // === Step 1: seed the conversation with the user prompt and notify observers. ===
  messages.push({ role: "user", content: options.prompt });
  await emit(options, { type: "run.started", taskId, workspaceRoot: options.workspaceRoot, model: options.model });

  try {
    // === Step 2: main turn loop (at most maxTurns iterations). ===
    for (let turn = 0; turn < options.maxTurns; turn++) {
      // 2a. Abort immediately if the caller cancelled the run.
      if (signal.aborted) {
        await emit(options, { type: "run.stopped", taskId });
        return;
      }

      // 2a′. Re-resolve settings so mid-run changes (config hot-reload,
      // permission mode switch) apply from this turn's API request onward.
      const settings = resolveSettings();
      ctx.permissionMode = settings.permissionMode ?? "normal";

      // 2b. Compact the context once it grows past the configured threshold.
      const compactionThreshold = options.compactionThresholdTokens ?? DEFAULT_COMPACTION_THRESHOLD_TOKENS;
      if (compactionThreshold > 0 && contextEstimateTokens >= compactionThreshold) {
        const cut = planCompaction(messages);
        if (cut !== undefined) {
          const removed = messages.slice(0, cut);
          try {
            const summaryResponse = await getClient(settings.baseURL, settings.apiKey).messages.create({
              model: settings.model,
              max_tokens: 4_000,
              system: "You are a context compactor. Produce a dense, factual summary of the conversation you are given.",
              messages: buildCompactionMessages(removed),
            }, { signal });
            const summary = summaryResponse.content
              .filter((block): block is Extract<typeof block, { type: "text" }> => block.type === "text")
              .map(block => block.text)
              .join("\n")
              .trim();
            if (summary) {
              messages.splice(0, cut, compactedContextMessage(summary));
              compactedThisRun = true;
              addUsage(runUsage, summaryResponse.usage);
              addUsage(session.usage, summaryResponse.usage);
              await emit(options, { type: "context.compacted", taskId, removedMessages: removed.length, keptMessages: messages.length });
            }
          } catch (error) {
            // Compaction is best-effort: on failure keep the full context.
            // An abort during the summary call must still stop the run.
            if (signal.aborted) throw error;
            console.error(`[hancode] context compaction failed, keeping full context: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }

      // 2c. Nudge the model to start wrapping up once we pass 80 % of the budget.
      if (!softLimitWarningSent && turn >= Math.floor(options.maxTurns * 0.8)) {
        messages.push({
          role: "user",
          content: "[HanCode system reminder] You are near the tool-turn limit. Do not call more tools unless strictly necessary. If you have enough information, provide the final answer now.",
        });
        softLimitWarningSent = true;
      }

      // 2d. Let the UI know a new turn has started.
      await emit(options, { type: "turn.started", taskId, turn: turn + 1 });

      // 2e. Stream the next model response from the Anthropic API. The
      // thinking syntax depends on the endpoint: `adaptive` is only accepted
      // by the official Anthropic API, gateways need `budget_tokens`.
      // Requests whose conversation contains image blocks are routed to the
      // configured vision model (text-only models reject image input); once
      // compaction summarizes the images away, requests fall back to the
      // main model automatically.
      const useVision = settings.vision !== undefined && settings.vision.model !== "" && messagesContainImages(messages);
      const requestModel = useVision && settings.vision ? settings.vision.model : settings.model;
      const requestBaseURL = useVision && settings.vision ? settings.vision.baseURL : settings.baseURL;
      const requestApiKey = useVision && settings.vision ? settings.vision.apiKey : settings.apiKey;
      const stream = getClient(requestBaseURL, requestApiKey).messages.stream({
        model: requestModel,
        max_tokens: 64_000,
        thinking: buildThinkingParam(requestBaseURL, settings.thinkingMode ?? "auto", settings.effort),
        output_config: settings.effort === "auto" ? undefined : { effort: settings.effort },
        system: options.system,
        tools: getToolDefinitions(options.web, options.allowedTools, mode),
        messages,
      }, { signal });

      // Forward text deltas to observers as they arrive.
      stream.on("text", delta => {
        void emit(options, { type: "output.delta", taskId, text: delta });
      });

      // Forward thinking deltas to observers as they arrive.
      stream.on("thinking", delta => {
        if (!thinkingStarted) {
          thinkingStarted = true;
          void emit(options, { type: "thinking.started", taskId });
        }
        void emit(options, { type: "thinking.delta", taskId, text: delta });
      });

      // Wait for the stream to finish and obtain the complete Message object.
      const message = await stream.finalMessage();

      // Emit the matching "thinking.finished" if we previously emitted "thinking.started".
      if (thinkingStarted) {
        thinkingStarted = false;
        await emit(options, { type: "thinking.finished", taskId });
      }

      // 2f. Accumulate token usage for this run and the whole session, and
      // refresh the context-size estimate that drives compaction.
      addUsage(runUsage, message.usage);
      addUsage(session.usage, message.usage);
      contextEstimateTokens = estimateContextTokens({
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        cacheCreationInputTokens: message.usage.cache_creation_input_tokens ?? 0,
        cacheReadInputTokens: message.usage.cache_read_input_tokens ?? 0,
      });

      // Append the assistant's full response to the conversation history.
      messages.push({ role: "assistant", content: message.content });
      await emitUsage(options, taskId, runUsage, session.usage);

      // 2g. If the model refused to answer, stop the run right away.
      if (message.stop_reason === "refusal") {
        await emit(options, { type: "run.refused", taskId });
        return;
      }

      // 2g2. When the output hit max_tokens mid-response, every tool_use block
      // in that message is suspect: its streamed input JSON was likely cut
      // short (the classic "JSON Parse error: Unterminated string"), or worse,
      // parsed "successfully" into a truncated object that silently misses
      // fields. Do not execute any of them; report recoverable errors so the
      // model can split the oversized work and retry.
      if (message.stop_reason === "max_tokens") {
        const truncatedUses = message.content.filter((block): block is ToolUseBlock => block.type === "tool_use");
        if (truncatedUses.length > 0) {
          const truncatedResults: ToolResultBlockParam[] = [];
          for (const toolUse of truncatedUses) {
            const content = "Tool call was cut off by the max_tokens output limit before its input completed. Do not repeat the same oversized call; split the work into smaller steps (e.g. several write_file/edit calls with shorter content) and regenerate.";
            // The lazy `input` getter may throw or hold partial JSON; replace it
            // with a plain value so the conversation stays serializable.
            Object.defineProperty(toolUse, "input", { value: {}, enumerable: true, writable: true, configurable: true });
            await emit(options, { type: "tool.started", taskId, toolUseId: toolUse.id, name: toolUse.name, input: {} });
            await emit(options, { type: "tool.finished", taskId, toolUseId: toolUse.id, name: toolUse.name, isError: true, contentPreview: content });
            truncatedResults.push({
              type: "tool_result",
              tool_use_id: toolUse.id,
              content,
              is_error: true,
            });
          }
          messages.push({ role: "user", content: truncatedResults });
          continue;
        }
      }

      // 2h. Extract every tool_use block from the model's response.
      const toolUses = message.content.filter((block): block is ToolUseBlock => block.type === "tool_use");

      // No tools requested → the model provided a final answer.
      if (toolUses.length === 0) {
        await emit(options, { type: "run.completed", taskId });
        return;
      }

      // 2i. Execute each requested tool, collecting the results.
      const toolResults: ToolResultBlockParam[] = [];
      for (const toolUse of toolUses) {
        // Cancelled mid-loop: do not start any further tools. Every remaining
        // tool_use still needs a paired tool_result, otherwise the next task in
        // this session fails Anthropic API validation (unanswered tool_use).
        if (signal.aborted) {
          toolResults.push(skippedToolResult(toolUse.id));
          continue;
        }

        // The SDK parses streamed tool input lazily on first access of `.input`;
        // malformed JSON emitted by the model (invalid escape, invalid number,
        // ...) throws a raw SyntaxError here. Turn that into a recoverable
        // per-tool error instead of killing the whole run, so the model can
        // regenerate the tool call and continue.
        let input: unknown;
        try {
          input = toolUse.input;
        } catch (error) {
          const content = `Tool input could not be parsed (${error instanceof Error ? error.message : String(error)}). Regenerate the tool call with valid JSON.`;
          // The broken lazy `input` getter lives on the block already stored in
          // history (2e); replace it with a plain value so the next API request
          // can serialize the conversation.
          Object.defineProperty(toolUse, "input", { value: {}, enumerable: true, writable: true, configurable: true });
          await emit(options, { type: "tool.started", taskId, toolUseId: toolUse.id, name: toolUse.name, input: {} });
          await emit(options, { type: "tool.finished", taskId, toolUseId: toolUse.id, name: toolUse.name, isError: true, contentPreview: content });
          toolResults.push({
            type: "tool_result",
            tool_use_id: toolUse.id,
            content,
            is_error: true,
          });
          continue;
        }

        const signature = toolCallSignature(toolUse.name, input);

        // Check how many times this exact call appeared in the recent window.
        const repeatedCount = recentToolCallSignatures.filter(item => item === signature).length;
        rememberToolCall(recentToolCallSignatures, signature);

        // Reject the call if it exceeds the repeat limit; feed back an error result instead.
        if (repeatedCount >= REPEATED_TOOL_CALL_LIMIT) {
          const content = "Repeated tool call refused: this exact tool call was already executed recently. Use the previous result already in context, choose a genuinely different necessary tool call, or provide the final answer now.";
          await emit(options, { type: "tool.started", taskId, toolUseId: toolUse.id, name: toolUse.name, input });
          await emit(options, { type: "tool.finished", taskId, toolUseId: toolUse.id, name: toolUse.name, isError: true, contentPreview: content });
          toolResults.push({
            type: "tool_result",
            tool_use_id: toolUse.id,
            content,
            is_error: true,
          });
          continue;
        }

        // Normal path: actually run the tool.
        await emit(options, { type: "tool.started", taskId, toolUseId: toolUse.id, name: toolUse.name, input });
        const result = await executeTool(toolUse.name, input, ctx);
        await emit(options, { type: "tool.finished", taskId, toolUseId: toolUse.id, name: toolUse.name, isError: Boolean(result.isError), contentPreview: preview(result.content) });
        toolResults.push({
          type: "tool_result",
          tool_use_id: toolUse.id,
          content: result.content,
          is_error: result.isError,
        });
      }

      // 2j. Feed all tool results back into the conversation as a single user message.
      messages.push({ role: "user", content: toolResults });
    }

    // === Step 3: loop finished without returning → we hit the maxTurns cap. ===
    await emit(options, { type: "run.max_turns", taskId, maxTurns: options.maxTurns });
  } catch (error) {
    // === Step 4: error handling ===
    if (signal.aborted) {
      await emit(options, { type: "run.stopped", taskId });
      return;
    }
    // If the run produced no meaningful conversation, roll back the initial user prompt
    // so the history stays clean. Skipped when compaction already rewrote the
    // history (positions no longer match).
    if (!compactedThisRun && messages.length === turnStart + 1) messages.splice(turnStart);
    const message = error instanceof Error ? error.message : String(error);
    await emit(options, { type: "run.error", taskId, message });
    throw error;
  }
}

async function emit(options: RunAgentOptions, event: AgentEvent): Promise<void> {
  await options.emit?.(event);
}

async function emitUsage(options: RunAgentOptions, taskId: string, taskUsage: UsageTotals, sessionUsage: UsageTotals): Promise<void> {
  await emit(options, {
    type: "usage.updated",
    taskId,
    taskUsage: { ...taskUsage },
    sessionUsage: { ...sessionUsage },
  });
}

/** True when any message in the conversation carries an image content block. */
function messagesContainImages(messages: MessageParam[]): boolean {
  return messages.some(message => {
    if (typeof message.content === "string") return false;
    return message.content.some(block => {
      // Top-level image blocks (user prompts)…
      if (block.type === "image") return true;
      // …and images nested inside tool_result contents (read_file/screenshot).
      if (block.type === "tool_result" && Array.isArray(block.content)) {
        return block.content.some(nested => nested.type === "image");
      }
      return false;
    });
  });
}

function preview(content: ToolResultContent, maxLength = 4_000): string {
  const text = typeof content === "string"
    ? content
    : content
        .map(block => {
          if (block.type === "text") return block.text;
          const source = block.source as { media_type?: string };
          return `[image: ${source.media_type ?? "unknown"}]`;
        })
        .join("\n");
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}\n\n[preview truncated]`;
}

function toolCallSignature(name: string, input: unknown): string {
  return `${name}:${stableStringify(input)}`;
}

/** Synthetic result for a tool_use that never ran because the user stopped the run. */
function skippedToolResult(toolUseId: string): ToolResultBlockParam {
  return {
    type: "tool_result",
    tool_use_id: toolUseId,
    content: "Tool execution skipped: the run was stopped by the user.",
    is_error: true,
  };
}

function rememberToolCall(recentToolCallSignatures: string[], signature: string): void {
  recentToolCallSignatures.push(signature);
  if (recentToolCallSignatures.length > RECENT_TOOL_CALL_WINDOW) recentToolCallSignatures.shift();
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}
