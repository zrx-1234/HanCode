import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessageParam } from "@anthropic-ai/sdk/resources/messages/messages";
import {
  createSession,
  endSession,
  listSessions,
  loadSession,
  saveSession,
  sessionsDir,
  setSessionContext,
} from "../src/sessions";

let dir: string;
let prevData: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hancode-sessions-"));
  prevData = process.env.HANCODE_DATA_DIR;
  process.env.HANCODE_DATA_DIR = dir;
});

afterEach(() => {
  if (prevData === undefined) delete process.env.HANCODE_DATA_DIR;
  else process.env.HANCODE_DATA_DIR = prevData;
});

function msg(role: "user" | "assistant", text: string): MessageParam {
  return { role, content: text };
}

describe("sessions archive", () => {
  test("createSession makes an empty session with its own files", () => {
    const meta = createSession("chat");
    expect(meta.mode).toBe("chat");
    expect(meta.messageCount).toBe(0);
    expect(existsSync(join(sessionsDir(), `${meta.id}.meta.json`))).toBe(true);
    expect(existsSync(join(sessionsDir(), `${meta.id}.jsonl`))).toBe(true);
    expect(loadSession(meta.id)?.messages).toEqual([]);
  });

  test("saveSession persists messages and refreshes count/title", () => {
    const meta = createSession("chat");
    const messages = [msg("user", "帮我看看系统信息"), msg("assistant", "好的")];
    const updated = saveSession(meta.id, messages);
    expect(updated?.messageCount).toBe(2);
    expect(updated?.title).toBe("帮我看看系统信息");
    expect(loadSession(meta.id)?.messages).toEqual(messages);
  });

  test("each session is isolated in its own file", () => {
    const a = createSession("chat");
    const b = createSession("workspace", "E:\\ws");
    saveSession(a.id, [msg("user", "general chat")]);
    saveSession(b.id, [msg("user", "workspace work")]);
    expect(loadSession(a.id)?.messages).toEqual([msg("user", "general chat")]);
    expect(loadSession(b.id)?.messages).toEqual([msg("user", "workspace work")]);
    expect(loadSession(b.id)?.meta.workspaceRoot).toBe("E:\\ws");
  });

  test("listSessions returns all sessions newest-first", () => {
    const a = createSession("chat");
    const b = createSession("chat");
    saveSession(a.id, [msg("user", "older")]);
    saveSession(b.id, [msg("user", "newer")]);
    const list = listSessions();
    expect(list.map(m => m.id)).toEqual([b.id, a.id]);
  });

  test("resuming writes back into the same session file", () => {
    const meta = createSession("chat");
    saveSession(meta.id, [msg("user", "first"), msg("assistant", "reply")]);
    const resumed = loadSession(meta.id)!;
    const grown = [...resumed.messages, msg("user", "follow-up")];
    saveSession(meta.id, grown);
    expect(loadSession(meta.id)?.messages).toEqual(grown);
    expect(listSessions()).toHaveLength(1);
  });

  test("setSessionContext updates mode/workspace without a new session", () => {
    const meta = createSession("chat");
    setSessionContext(meta.id, "workspace", "E:\\proj");
    const loaded = loadSession(meta.id)!;
    expect(loaded.meta.mode).toBe("workspace");
    expect(loaded.meta.workspaceRoot).toBe("E:\\proj");
    expect(listSessions()).toHaveLength(1);
  });

  test("endSession stamps endedAt", () => {
    const meta = createSession("chat");
    endSession(meta.id);
    expect(loadSession(meta.id)?.meta.endedAt).toBeTruthy();
  });

  test("listSessions on a missing directory yields empty", () => {
    expect(listSessions()).toEqual([]);
  });

  test("loadSession on an unknown id yields undefined", () => {
    expect(loadSession("nope")).toBeUndefined();
  });
});
