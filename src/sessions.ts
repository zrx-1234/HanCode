import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MessageParam } from "@anthropic-ai/sdk/resources/messages/messages";
import type { AgentMode } from "./agent/types";
import { getDataDir } from "./config";
import { HISTORY_MAX_MESSAGES, loadHistoryFromPath, sanitizeHistory, saveHistoryToPath } from "./sessionHistory";

/**
 * Per-session conversation archive. Every "session" (one continuous run from
 * opening a window / starting a new chat / resuming, until the window closes or
 * the workspace is switched) is stored as its own pair of files under a single
 * global directory, so opening the app always starts empty and past work is
 * browsable / resumable instead of being auto-loaded into every instance.
 *
 * Layout: `<dataDir>/sessions/<id>.jsonl` (messages) + `<id>.meta.json` (index
 * entry). There is no central index file: the list is built by scanning the
 * directory, which keeps concurrent app instances from racing on a shared file.
 */

export type SessionMeta = {
  id: string;
  mode: AgentMode;
  workspaceRoot?: string;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  title: string;
  messageCount: number;
};

export function sessionsDir(): string {
  return join(getDataDir(), "sessions");
}

function metaPath(id: string): string {
  return join(sessionsDir(), `${id}.meta.json`);
}

function messagesPath(id: string): string {
  return join(sessionsDir(), `${id}.jsonl`);
}

/** Create a new empty session and return its metadata. */
export function createSession(mode: AgentMode, workspaceRoot?: string): SessionMeta {
  const now = new Date().toISOString();
  const meta: SessionMeta = {
    id: randomUUID(),
    mode,
    workspaceRoot,
    startedAt: now,
    updatedAt: now,
    title: "",
    messageCount: 0,
  };
  writeMeta(meta);
  saveHistoryToPath(messagesPath(meta.id), []);
  return meta;
}

/** Persist the live session messages into its archive file and refresh metadata. */
export function saveSession(id: string, messages: MessageParam[]): SessionMeta | undefined {
  const meta = readMeta(id);
  if (!meta) return undefined;
  const trimmed = sanitizeHistory(messages).slice(-HISTORY_MAX_MESSAGES);
  saveHistoryToPath(messagesPath(id), trimmed);
  meta.messageCount = trimmed.length;
  meta.updatedAt = new Date().toISOString();
  const title = deriveTitle(trimmed);
  if (title) meta.title = title;
  writeMeta(meta);
  return meta;
}

/** Mark a session finished (window close / switch / new chat). */
export function endSession(id: string): void {
  const meta = readMeta(id);
  if (!meta) return;
  meta.endedAt = new Date().toISOString();
  writeMeta(meta);
}

/** Update a session's mode / workspace without ending it (general → attach). */
export function setSessionContext(id: string, mode: AgentMode, workspaceRoot?: string): void {
  const meta = readMeta(id);
  if (!meta) return;
  meta.mode = mode;
  meta.workspaceRoot = workspaceRoot;
  meta.updatedAt = new Date().toISOString();
  writeMeta(meta);
}

/** Load a session's metadata plus sanitized messages for resuming. */
export function loadSession(id: string): { meta: SessionMeta; messages: MessageParam[] } | undefined {
  const meta = readMeta(id);
  if (!meta) return undefined;
  const messages = sanitizeHistory(loadHistoryFromPath(messagesPath(id)).slice(-HISTORY_MAX_MESSAGES));
  return { meta, messages };
}

/** All sessions, most recently updated first. Missing directory yields []. */
export function listSessions(): SessionMeta[] {
  const dir = sessionsDir();
  if (!existsSync(dir)) return [];
  const metas: SessionMeta[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".meta.json")) continue;
    const meta = readMeta(name.slice(0, -".meta.json".length));
    if (meta) metas.push(meta);
  }
  metas.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return metas;
}

/* --- internals --- */

function readMeta(id: string): SessionMeta | undefined {
  try {
    return JSON.parse(readFileSync(metaPath(id), "utf8")) as SessionMeta;
  } catch {
    return undefined;
  }
}

function writeMeta(meta: SessionMeta): void {
  mkdirSync(sessionsDir(), { recursive: true });
  writeFileSync(metaPath(meta.id), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
}

/** First real user message, trimmed, as the list preview title. */
function deriveTitle(messages: MessageParam[]): string {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = typeof message.content === "string"
      ? message.content
      : (message.content as Array<{ type: string; text?: string }>)
          .filter(block => block.type === "text")
          .map(block => String(block.text ?? ""))
          .join("");
    const trimmed = text.trim();
    if (trimmed && !trimmed.startsWith("[HanCode system reminder]")) return trimmed.slice(0, 60);
  }
  return "";
}
