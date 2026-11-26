#!/usr/bin/env bun
import Anthropic from "@anthropic-ai/sdk";
import { createInterface } from "node:readline/promises";
import { buildSystemPrompt } from "./agent/prompt";
import { runAgent } from "./agent/loop";
import { createTerminalEventSink } from "./agent/render";
import { createAgentSession } from "./agent/types";
import type { AgentMode, AgentSession, ConfirmationRequest } from "./agent/types";
import { getDataDir, loadConfig } from "./config";
import { appendSessionHistory, clearSessionHistory, loadSessionHistory, saveSessionHistory } from "./sessionHistory";
import { seedRulesFile } from "./security/rules";
import { createTerminalConfirmation } from "./security/confirmation";

/** Where this session's conversation is persisted: the workspace, or the data dir in chat mode. */
function historyRoot(mode: AgentMode, workspaceRoot: string): string {
  return mode === "chat" ? getDataDir() : workspaceRoot;
}

async function main(): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  try {
    console.log("HanCode interactive mode");
    // First run seeds the global rules file (never touched again by HanCode).
    seedRulesFile();
    const workspaceInput = (await rl.question("Workspace path (press Enter for general chat mode): ")).trim();
    let mode: AgentMode = workspaceInput ? "workspace" : "chat";
    let config: ReturnType<typeof loadConfig>;
    try {
      config = loadConfig(workspaceInput || ".");
    } catch (error) {
      console.error(`Cannot open workspace: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
    let system = buildSystemPrompt(config.workspaceRoot, config.memory, undefined, mode);
    let session = createAgentSession();
    const confirm = createTerminalConfirmation(query => rl.question(query));

    // Restore the persisted conversation so context survives restarts.
    const history = loadSessionHistory(historyRoot(mode, config.workspaceRoot));
    if (history.length > 0) {
      session.messages.push(...history);
      console.log(`HanCode restored ${history.length} messages from the previous conversation (type new to start over).`);
    }

    printStatus(config, mode);

    while (true) {
      const input = (await rl.question("HanCode > ")).trim();
      if (!input) continue;
      if (input === "exit" || input === "quit") break;
      if (input === "new") {
        session.messages.length = 0;
        clearSessionHistory(historyRoot(mode, config.workspaceRoot));
        console.log("Started a new conversation.");
        continue;
      }
      // /workspace <path>: select a running directory mid-conversation. The
      // current conversation is written into the target workspace metadata and
      // the session continues there with write access.
      if (input === "/workspace" || input.startsWith("/workspace ")) {
        const target = input.slice("/workspace".length).trim();
        if (!target) {
          console.log("Usage: /workspace <path>");
          continue;
        }
        try {
          const nextConfig = loadConfig(target);
          // Append after the target's existing history (never overwrite it).
          session.messages = appendSessionHistory(nextConfig.workspaceRoot, session.messages);
          mode = "workspace";
          config = nextConfig;
          system = buildSystemPrompt(config.workspaceRoot, config.memory, undefined, mode);
          console.log(`Workspace attached: ${config.workspaceRoot} (conversation appended to its .hancode metadata; ${session.messages.length} messages total, existing history preserved).`);
          printStatus(config, mode);
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
        }
        continue;
      }
      await runOnce(input, config, system, session, confirm, mode);
    }
  } finally {
    rl.close();
  }
}

function printStatus(config: ReturnType<typeof loadConfig>, mode: AgentMode): void {
  if (mode === "chat") {
    console.log("HanCode mode: general chat (read-only; no workspace). Use /workspace <path> to select a running directory.");
  } else {
    console.log(`HanCode workspace: ${config.workspaceRoot}`);
  }
  console.log(`HanCode model: ${config.model}`);
  console.log(`HanCode effort: ${config.effort}`);
  console.log(`HanCode base URL: ${config.baseURL}`);
  console.log(`HanCode web: ${config.web.enabled ? "enabled" : "disabled"}`);
  if (!config.apiKey) console.log("HanCode API key: not set in hancode.config.json; SDK fallback auth will be used if available.");
  console.log("Type exit or quit to leave.\n");
}

async function runOnce(
  prompt: string,
  config: ReturnType<typeof loadConfig>,
  system: string,
  session: AgentSession,
  confirm: (request: ConfirmationRequest) => Promise<boolean>,
  mode: AgentMode,
): Promise<void> {
  const eventSink = createTerminalEventSink();

  try {
    await runAgent({
      prompt,
      workspaceRoot: config.workspaceRoot,
      mode,
      apiKey: config.apiKey,
      model: config.model,
      baseURL: config.baseURL,
      maxTurns: config.maxTurns,
      effort: config.effort,
      thinkingMode: config.thinkingMode,
      vision: config.vision.model !== "" ? config.vision : undefined,
      compactionThresholdTokens: config.compactionThresholdTokens,
      web: config.web,
      memory: config.memory,
      system,
      emit: eventSink,
      session,
      confirm,
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error("Missing or invalid Anthropic credentials. Set apiKey in hancode.config.json.");
    } else if (error instanceof Anthropic.RateLimitError) {
      console.error("Anthropic rate limit reached. Try again later.");
    } else if (error instanceof Anthropic.APIError) {
      console.error(`Anthropic API error ${error.status}: ${error.message}`);
    } else if (error instanceof Error) {
      console.error(error.message);
    } else {
      console.error(String(error));
    }
  } finally {
    // Persist the conversation after every task end (completed or failed).
    saveSessionHistory(historyRoot(mode, config.workspaceRoot), session.messages);
  }
}

await main();
