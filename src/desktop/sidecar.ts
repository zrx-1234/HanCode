#!/usr/bin/env bun
import { createInterface } from "node:readline/promises";
import Anthropic from "@anthropic-ai/sdk";
import { buildSystemPrompt } from "../agent/prompt";
import { runAgent } from "../agent/loop";
import { createAgentSession } from "../agent/types";
import type { AgentEvent, AgentMode, AgentSession, ConfirmationRequest, PermissionMode } from "../agent/types";
import { getConfigPath, getDataDir, loadConfig, readRawConfig, writeConfig } from "../config";
import { activateProfile, deleteProfile, listProfiles, saveProfile } from "../profiles";
import { saveDisabledSkills } from "../skills/state";
import { getSkillRegistry } from "../skills/registry";
import { buildUserContent } from "./sidecarContent";
import type { ImageAttachment } from "./sidecarContent";
import { appendSessionHistory, clearSessionHistory, loadSessionHistory, saveSessionHistory } from "../sessionHistory";
import { seedRulesFile } from "../security/rules";

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

type SidecarCommand =
  | { id: string; type: "workspace.open"; workspacePath: string }
  | { id: string; type: "workspace.attach"; workspacePath: string }
  | { id: string; type: "workspace.info" }
  | { id: string; type: "task.start"; taskId: string; prompt: string; images?: ImageAttachment[] }
  | { id: string; type: "task.stop"; taskId: string }
  | { id: string; type: "session.clear" }
  | { id: string; type: "confirmation.respond"; confirmationId: string; allowed: boolean }
  | { id: string; type: "permission.setMode"; mode: PermissionMode }
  | { id: string; type: "config.get" }
  | { id: string; type: "config.update"; config: Record<string, unknown> }
  | { id: string; type: "profiles.list" }
  | { id: string; type: "profiles.save"; name: string; config: Record<string, unknown> }
  | { id: string; type: "profiles.delete"; name: string }
  | { id: string; type: "profiles.activate"; name: string }
  | { id: string; type: "skills.list" }
  | { id: string; type: "skills.setDisabled"; disabled: string[] }
  | { id: string; type: "shutdown" };

type WorkspaceState = {
  config: ReturnType<typeof loadConfig>;
  system: string;
  session: AgentSession;
  permissionMode: PermissionMode;
  mode: AgentMode;
};

type PendingConfirmation = {
  resolve: (allowed: boolean) => void;
};

let workspace: WorkspaceState;
let activeTask: { taskId: string; controller: AbortController } | undefined;
const pendingConfirmations = new Map<string, PendingConfirmation>();
let pendingPermissionMode: PermissionMode = "normal";

/**
 * The sidecar always has a usable state: before any directory is opened it runs
 * in general chat mode (read-only assistant, conversation under the data dir).
 */
function createChatWorkspace(): WorkspaceState {
  const config = loadConfig(".");
  const session = createAgentSession();
  session.messages.push(...loadSessionHistory(getDataDir()));
  return {
    config,
    // System prompt is a frozen snapshot per task sequence — memory edits
    // mid-session land on disk and enter the prompt from the next task.
    system: buildSystemPrompt(config.workspaceRoot, config.memory, { inlineImages: true }, "chat"),
    session,
    permissionMode: pendingPermissionMode,
    mode: "chat",
  };
}

// First run seeds the global rules file (never touched again by HanCode), then
// boot straight into general chat mode so tasks work without opening a folder.
seedRulesFile();
workspace = createChatWorkspace();

for await (const line of rl) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  let command: SidecarCommand;
  try {
    command = JSON.parse(trimmed) as SidecarCommand;
  } catch (error) {
    sendEvent({ type: "run.error", taskId: "unknown", message: `Invalid sidecar command: ${error instanceof Error ? error.message : String(error)}` });
    continue;
  }
  void handleCommand(command);
}

async function handleCommand(command: SidecarCommand): Promise<void> {
  try {
    switch (command.type) {
      case "workspace.open": {
        const config = loadConfig(command.workspacePath);
        const session = createAgentSession();
        // Restore the persisted conversation so context survives app restarts.
        session.messages.push(...loadSessionHistory(config.workspaceRoot));
        workspace = {
          config,
          // System prompt is a frozen snapshot per task sequence — memory edits
          // mid-session land on disk and enter the prompt from the next task.
          system: buildSystemPrompt(config.workspaceRoot, config.memory, { inlineImages: true }, "workspace"),
          session,
          permissionMode: pendingPermissionMode,
          mode: "workspace",
        };
        sendResponse(command.id, true, workspaceInfo(workspace));
        return;
      }
      case "workspace.attach": {
        if (activeTask) throw new Error("Stop the running task before attaching a workspace.");
        // Select a running directory mid-conversation: APPEND the current chat
        // after the target's existing history (never overwrite it), and adopt
        // the combined history so subsequent task-end saves preserve both.
        const config = loadConfig(command.workspacePath);
        workspace.session.messages = appendSessionHistory(config.workspaceRoot, workspace.session.messages);
        workspace.config = config;
        workspace.mode = "workspace";
        workspace.system = buildSystemPrompt(config.workspaceRoot, config.memory, { inlineImages: true }, "workspace");
        sendResponse(command.id, true, workspaceInfo(workspace));
        return;
      }
      case "workspace.info": {
        sendResponse(command.id, true, workspaceInfo(workspace));
        return;
      }
      case "task.start": {
        if (activeTask) throw new Error("A task is already running.");
        // Validate attachments up front so bad input fails this command
        // (error response to the UI) instead of surfacing as a mid-task error.
        const content = buildUserContent(command.prompt, command.images);
        const controller = new AbortController();
        activeTask = { taskId: command.taskId, controller };
        sendResponse(command.id, true, { taskId: command.taskId });
        runTask(command.taskId, content, controller).catch(error => {
          sendEvent({ type: "run.error", taskId: command.taskId, message: errorToMessage(error) });
        });
        return;
      }
      case "task.stop": {
        if (activeTask?.taskId === command.taskId) {
          sendEvent({ type: "run.stopped", taskId: command.taskId });
          activeTask.controller.abort();
          resolveAllConfirmations(false);
          activeTask = undefined;
        }
        sendResponse(command.id, true);
        return;
      }
      case "session.clear": {
        if (activeTask) throw new Error("Stop the running task before starting a new conversation.");
        workspace.session = createAgentSession();
        clearSessionHistory(historyRoot(workspace));
        sendResponse(command.id, true, workspaceInfo(workspace));
        return;
      }
      case "confirmation.respond": {
        const pending = pendingConfirmations.get(command.confirmationId);
        if (!pending) throw new Error(`Unknown confirmation id: ${command.confirmationId}`);
        pendingConfirmations.delete(command.confirmationId);
        pending.resolve(command.allowed);
        sendResponse(command.id, true);
        return;
      }
      case "permission.setMode": {
        pendingPermissionMode = command.mode;
        if (workspace) workspace.permissionMode = command.mode;
        sendResponse(command.id, true, { mode: command.mode });
        return;
      }
      case "config.get": {
        sendResponse(command.id, true, { path: getConfigPath(), config: readRawConfig() });
        return;
      }
      case "config.update": {
        writeConfig(command.config);
        // Reload the open workspace (if any) so new apiKey/model/baseURL/web
        // settings apply to subsequent tasks without an app restart. The
        // conversation session is kept so multi-turn context survives.
        reloadWorkspaceConfig();
        sendResponse(command.id, true, {
          path: getConfigPath(),
          workspace: workspace ? workspaceInfo(workspace) : undefined,
        });
        return;
      }
      case "profiles.list": {
        sendResponse(command.id, true, { profiles: listProfiles() });
        return;
      }
      case "profiles.save": {
        // When the profile is active this also refreshes the main config;
        // reload the workspace so the change reaches the running task.
        saveProfile(command.name, command.config);
        reloadWorkspaceConfig();
        sendResponse(command.id, true, {
          profiles: listProfiles(),
          workspace: workspace ? workspaceInfo(workspace) : undefined,
        });
        return;
      }
      case "profiles.delete": {
        deleteProfile(command.name);
        sendResponse(command.id, true, { profiles: listProfiles() });
        return;
      }
      case "profiles.activate": {
        // Copies the profile into the main config file, then hot-reloads the
        // open workspace so the next turn (even of a running task) uses it.
        activateProfile(command.name);
        reloadWorkspaceConfig();
        sendResponse(command.id, true, {
          profiles: listProfiles(),
          config: readRawConfig(),
          workspace: workspace ? workspaceInfo(workspace) : undefined,
        });
        return;
      }
      case "skills.list": {
        sendResponse(command.id, true, { skills: skillSummaries() });
        return;
      }
      case "skills.setDisabled": {
        // Persist the toggle state and apply it to the registry; the system
        // prompt is rebuilt so the change reaches the next task (the running
        // task's ctx and prompt are already snapshotted).
        await saveDisabledSkills(command.disabled);
        getSkillRegistry().setDisabled(new Set(command.disabled));
        workspace.system = buildSystemPrompt(workspace.config.workspaceRoot, workspace.config.memory, { inlineImages: true }, workspace.mode);
        sendResponse(command.id, true, { skills: skillSummaries() });
        return;
      }
      case "shutdown": {
        activeTask?.controller.abort();
        resolveAllConfirmations(false);
        sendResponse(command.id, true);
        process.exit(0);
      }
    }
  } catch (error) {
    sendResponse(command.id, false, undefined, errorToMessage(error));
  }
}

/** Installed skills with their toggle state, for the management UI. */
function skillSummaries(): Array<Record<string, unknown>> {
  const disabled = getSkillRegistry().getDisabled();
  return getSkillRegistry().listAll().map(skill => ({
    name: skill.name,
    description: skill.manifest.description,
    version: skill.manifest.version,
    triggers: skill.manifest.triggers.slice(0, 6),
    requiresPython: skill.manifest.requiresPython ?? false,
    enabled: !disabled.has(skill.name),
  }));
}

/** Reloads the effective config and rebuilds the frozen system prompt (memory included). */
function reloadWorkspaceConfig(): void {
  workspace.config = loadConfig(workspace.config.workspaceRoot);
  workspace.system = buildSystemPrompt(workspace.config.workspaceRoot, workspace.config.memory, { inlineImages: true }, workspace.mode);
}

/** Conversation persistence root: the workspace, or the data dir in chat mode. */
function historyRoot(state: WorkspaceState): string {
  return state.mode === "chat" ? getDataDir() : state.config.workspaceRoot;
}

function workspaceInfo(state: WorkspaceState) {
  const { config } = state;
  return {
    mode: state.mode,
    workspaceRoot: state.mode === "workspace" ? config.workspaceRoot : undefined,
    model: config.model,
    baseURL: config.baseURL,
    effort: config.effort,
    maxTurns: config.maxTurns,
    webEnabled: config.web.enabled,
    // Sanitized conversation replayed as context for the next task; the UI
    // also renders it as message bubbles.
    history: state.session.messages,
  };
}

async function runTask(taskId: string, prompt: string | ReturnType<typeof buildUserContent>, controller: AbortController): Promise<void> {
  const current = workspace;
  try {
    await runAgent({
      taskId,
      prompt,
      workspaceRoot: current.config.workspaceRoot,
      mode: current.mode,
      dataDir: getDataDir(),
      apiKey: current.config.apiKey,
      model: current.config.model,
      baseURL: current.config.baseURL,
      maxTurns: current.config.maxTurns,
      effort: current.config.effort,
      thinkingMode: current.config.thinkingMode,
      vision: current.config.vision.model !== "" ? current.config.vision : undefined,
      compactionThresholdTokens: current.config.compactionThresholdTokens,
      web: current.config.web,
      memory: current.config.memory,
      system: current.system,
      session: current.session,
      signal: controller.signal,
      permissionMode: current.permissionMode,
      emit: event => sendEvent(event),
      confirm: request => requestConfirmation(taskId, request),
      // Per-turn settings snapshot reading the (hot-reloaded) workspace state:
      // config edits and permission-mode switches apply from the next turn of
      // the *running* task, not only the next task.
      liveSettings: () => ({
        apiKey: current.config.apiKey,
        model: current.config.model,
        baseURL: current.config.baseURL,
        effort: current.config.effort,
        thinkingMode: current.config.thinkingMode,
        vision: current.config.vision,
        permissionMode: current.permissionMode,
      }),
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      sendEvent({ type: "run.error", taskId, message: "Missing or invalid Anthropic credentials. Set apiKey in hancode.config.json." });
    } else if (error instanceof Anthropic.RateLimitError) {
      sendEvent({ type: "run.error", taskId, message: "Anthropic rate limit reached. Try again later." });
    } else if (error instanceof Anthropic.APIError) {
      sendEvent({ type: "run.error", taskId, message: `Anthropic API error ${error.status}: ${error.message}` });
    } else if (!controller.signal.aborted) {
      sendEvent({ type: "run.error", taskId, message: errorToMessage(error) });
    }
  } finally {
    if (activeTask?.taskId === taskId) activeTask = undefined;
    resolveAllConfirmations(false);
    // Persist the conversation (context + display) after every task end,
    // whether it completed, stopped, or errored. In chat mode it lives under
    // the data dir; workspace mode keeps it in the workspace metadata.
    saveSessionHistory(historyRoot(current), current.session.messages);
    // Post-task memory review: distill durable facts from this task into the
    // persistent memory. Best-effort and silent on failure — a review problem
    // must never surface as a task error. Skipped when aborted (the task was
    // stopped mid-flight; a partial transcript teaches bad lessons).
    if (current.config.memory.enabled && current.config.memory.reviewEnabled && !controller.signal.aborted) {
      try {
        await reviewTaskMemory(taskId, current);
      } catch (error) {
        console.error(`[hancode] memory review failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      // The review may have edited memory; rebuild the frozen prompt so the
      // next task starts with the updated snapshot.
      workspace.system = buildSystemPrompt(workspace.config.workspaceRoot, workspace.config.memory, { inlineImages: true }, workspace.mode);
    }
  }
}

/**
 * One-shot review agent: re-reads the finished task's transcript and applies
 * its add/remove decisions to MEMORY.md, emitting a "memory.updated" event for
 * the UI when anything actually changed.
 */
async function reviewTaskMemory(taskId: string, state: WorkspaceState): Promise<void> {
  const messages = state.session.messages;
  if (messages.length === 0) return;
  const { runAgent } = await import("../agent/loop");
  const { buildReviewPrompt, buildTranscriptForReview, applyReviewResult } = await import("../memoryReview");
  const collect: string[] = [];
  const reviewSession = (await import("../agent/types")).createAgentSession();
  await runAgent({
    prompt: `${buildTranscriptForReview(messages)}\n\n${buildReviewPrompt(messages)}`,
    workspaceRoot: state.config.workspaceRoot,
    apiKey: state.config.apiKey,
    model: state.config.model,
    baseURL: state.config.baseURL,
    maxTurns: 1,
    effort: "low",
    thinkingMode: state.config.thinkingMode,
    vision: state.config.vision.model !== "" ? state.config.vision : undefined,
    compactionThresholdTokens: state.config.compactionThresholdTokens,
    web: state.config.web,
    system: "You are a memory reviewer for a coding agent. You review finished task conversations and distill durable facts into persistent memory. Never call tools; reply with the JSON the instructions ask for.",
    session: reviewSession,
    emit: event => {
      if (event.type === "output.delta") collect.push(event.text);
    },
  });
  const outcome = await applyReviewResult(collect.join(""), state.config.memory);
  if (!outcome.nothingToSave && (outcome.added > 0 || outcome.removed > 0)) {
    sendEvent({ type: "memory.updated", taskId, added: outcome.added, removed: outcome.removed });
  }
}

async function requestConfirmation(taskId: string, request: ConfirmationRequest): Promise<boolean> {
  const confirmationId = `confirm-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  sendEvent({ type: "confirmation.requested", taskId, confirmationId, request });
  return await new Promise<boolean>(resolve => {
    pendingConfirmations.set(confirmationId, { resolve });
  });
}

function resolveAllConfirmations(allowed: boolean): void {
  for (const [, pending] of pendingConfirmations) pending.resolve(allowed);
  pendingConfirmations.clear();
}

function sendResponse(id: string, ok: boolean, result?: unknown, error?: string): void {
  writeJson(ok ? { type: "response", id, ok, result } : { type: "response", id, ok, error });
}

function sendEvent(event: AgentEvent): void {
  writeJson({ type: "agent.event", event });
}

function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function errorToMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
