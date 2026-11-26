#!/usr/bin/env bun
import Anthropic from "@anthropic-ai/sdk";
import { createInterface } from "node:readline/promises";
import { buildSystemPrompt } from "./agent/prompt";
import { runAgent } from "./agent/loop";
import { createTerminalEventSink } from "./agent/render";
import { createAgentSession } from "./agent/types";
import type { AgentMode, AgentSession, ConfirmationRequest } from "./agent/types";
import { loadConfig } from "./config";
import { createSession, endSession, listSessions, loadSession, saveSession, setSessionContext } from "./sessions";
import { seedRulesFile } from "./security/rules";
import { createTerminalConfirmation } from "./security/confirmation";

async function main(): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let sessionId = "";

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
    // Every launch starts with an EMPTY session; past work is in the archive.
    sessionId = createSession(mode, mode === "workspace" ? config.workspaceRoot : undefined).id;
    const session = createAgentSession();
    const confirm = createTerminalConfirmation(query => rl.question(query));

    printStatus(config, mode);

    while (true) {
      const input = (await rl.question("HanCode > ")).trim();
      if (!input) continue;
      if (input === "exit" || input === "quit") break;
      if (input === "new") {
        endSession(sessionId);
        sessionId = createSession(mode, mode === "workspace" ? config.workspaceRoot : undefined).id;
        session.messages.length = 0;
        console.log("Started a new conversation.");
        continue;
      }
      if (input === "/sessions") {
        const sessions = listSessions();
        if (sessions.length === 0) console.log("No saved sessions.");
        for (const s of sessions) {
          console.log(`${s.id}  [${s.mode}]${s.workspaceRoot ? ` ${s.workspaceRoot}` : ""}  ${s.messageCount} msgs  ${s.updatedAt}  ${s.title || "(empty)"}`);
        }
        console.log("Use /resume <id> to continue a session.");
        continue;
      }
      if (input === "/resume" || input.startsWith("/resume ")) {
        const id = input.slice("/resume".length).trim();
        const loaded = id ? loadSession(id) : undefined;
        if (!loaded) {
          console.log("Usage: /resume <id> (see /sessions)");
          continue;
        }
        endSession(sessionId);
        session.messages.length = 0;
        session.messages.push(...loaded.messages);
        sessionId = loaded.meta.id;
        mode = loaded.meta.mode;
        config = loaded.meta.workspaceRoot ? loadConfig(loaded.meta.workspaceRoot) : loadConfig(".");
        system = buildSystemPrompt(config.workspaceRoot, config.memory, undefined, mode);
        console.log(`Resumed session ${id} (${loaded.messages.length} messages).`);
        printStatus(config, mode);
        continue;
      }
      // /workspace <path>: bind a running directory to the CURRENT session
      // (general → workspace); the same session continues with write access.
      if (input === "/workspace" || input.startsWith("/workspace ")) {
        const target = input.slice("/workspace".length).trim();
        if (!target) {
          console.log("Usage: /workspace <path>");
          continue;
        }
        try {
          const nextConfig = loadConfig(target);
          setSessionContext(sessionId, "workspace", nextConfig.workspaceRoot);
          mode = "workspace";
          config = nextConfig;
          system = buildSystemPrompt(config.workspaceRoot, config.memory, undefined, mode);
          console.log(`Workspace attached: ${config.workspaceRoot} (same session continues with write access).`);
          printStatus(config, mode);
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
        }
        continue;
      }
      await runOnce(input, config, system, session, confirm, mode, sessionId);
    }
  } finally {
    if (sessionId) endSession(sessionId);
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
  console.log("Commands: new, /sessions, /resume <id>, /workspace <path>, exit.\n");
}

async function runOnce(
  prompt: string,
  config: ReturnType<typeof loadConfig>,
  system: string,
  session: AgentSession,
  confirm: (request: ConfirmationRequest) => Promise<boolean>,
  mode: AgentMode,
  sessionId: string,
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
    // Persist into the current session's archive file after every task end.
    saveSession(sessionId, session.messages);
  }
}

await main();
