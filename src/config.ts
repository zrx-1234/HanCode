import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_COMPACTION_THRESHOLD_TOKENS } from "./agent/compaction";
import { DEFAULT_MEMORY_CHAR_LIMIT } from "./memory";
import type { ThinkingMode } from "./agent/thinking";

export type EffortConfig = "auto" | "low" | "medium" | "high" | "xhigh" | "max";
export type WebSearchAdapterConfig = "tavily" | "brave" | "searxng";
export type WebFetchAdapterConfig = "http" | "tavily";

export type WebConfig = {
  enabled: boolean;
  allowedDomains: string[];
  blockedDomains: string[];
  search: {
    enabled: boolean;
    adapter: WebSearchAdapterConfig;
    maxResults: number;
    tavilyApiKey: string;
    tavilyEndpointUrl: string;
    braveApiKey: string;
    searxngEndpointUrl: string;
  };
  fetch: {
    enabled: boolean;
    adapter: WebFetchAdapterConfig;
    timeoutMs: number;
    maxBytes: number;
    maxChars: number;
    cacheTtlMs: number;
    tavilyApiKey: string;
    tavilyEndpointUrl: string;
  };
};

/**
 * Vision (multimodal) model settings: requests containing image blocks are
 * routed to this model. An empty `model` disables routing (all requests go to
 * the main text model). `baseURL`/`apiKey` fall back to the top-level values.
 */
export type VisionConfig = {
  model: string;
  baseURL: string;
  apiKey: string;
};

export type HanCodeConfig = {
  workspaceRoot: string;
  apiKey: string;
  model: string;
  baseURL: string;
  maxTurns: number;
  effort: EffortConfig;
  /** Selection of the `thinking` request parameter syntax; see agent/thinking.ts. */
  thinkingMode: ThinkingMode;
  vision: VisionConfig;
  web: WebConfig;
  /** Context size (tokens) that triggers automatic compaction; 0 disables it. */
  compactionThresholdTokens: number;
  /** Persistent memory settings; see memory.ts. */
  memory: MemoryConfig;
};

/** Persistent memory settings (MEMORY.md injection, memory tool, auto review). */
export type MemoryConfig = {
  /** Whether the memory block is injected and the `memory` tool is offered. */
  enabled: boolean;
  /** Cap on the rendered memory text; prevents unbounded growth. */
  charLimit: number;
  /** Whether tasks are auto-reviewed for memorable facts after completion. */
  reviewEnabled: boolean;
};

type ConfigFile = {
  apiKey?: string;
  model?: string;
  baseURL?: string;
  maxTurns?: number;
  effort?: string;
  thinkingMode?: string;
  compactionThresholdTokens?: number;
  vision?: VisionConfigFile;
  web?: WebConfigFile;
  memory?: MemoryConfigFile;
};

type VisionConfigFile = {
  model?: string;
  baseURL?: string;
  apiKey?: string;
};

type MemoryConfigFile = {
  enabled?: boolean;
  charLimit?: number;
  reviewEnabled?: boolean;
};

type WebConfigFile = {
  enabled?: boolean;
  allowedDomains?: string[];
  blockedDomains?: string[];
  search?: {
    enabled?: boolean;
    adapter?: string;
    maxResults?: number;
    tavilyApiKey?: string;
    tavilyEndpointUrl?: string;
    braveApiKey?: string;
    searxngEndpointUrl?: string;
  };
  fetch?: {
    enabled?: boolean;
    adapter?: string;
    timeoutMs?: number;
    maxBytes?: number;
    maxChars?: number;
    cacheTtlMs?: number;
    tavilyApiKey?: string;
    tavilyEndpointUrl?: string;
  };
};

export function loadConfig(workspacePath: string): HanCodeConfig {
  const workspaceRoot = resolveWorkspaceRoot(workspacePath);
  const configFile = readConfigFile();
  return {
    workspaceRoot,
    apiKey: configFile.apiKey ?? "",
    model: configFile.model || "claude-opus-4-8",
    baseURL: configFile.baseURL || "https://api.anthropic.com",
    maxTurns: configFile.maxTurns ?? 100,
    effort: parseEffort(configFile.effort),
    thinkingMode: parseThinkingMode(configFile.thinkingMode),
    vision: parseVisionConfig(configFile.vision, configFile.baseURL || "https://api.anthropic.com", configFile.apiKey ?? ""),
    compactionThresholdTokens: configFile.compactionThresholdTokens ?? DEFAULT_COMPACTION_THRESHOLD_TOKENS,
    web: parseWebConfig(configFile.web),
    memory: parseMemoryConfig(configFile.memory),
  };
}

export function resolveWorkspaceRoot(workspacePath: string): string {
  const candidate = resolve(process.cwd(), workspacePath.trim() || ".");
  const real = realpathSync(candidate);
  if (!statSync(real).isDirectory()) throw new Error(`Workspace is not a directory: ${workspacePath}`);
  return real;
}

/** Path of `hancode.config.json` (see getConfigDir for how the directory is chosen). */
export function getConfigPath(): string {
  return join(getConfigDir(), "hancode.config.json");
}

/**
 * Directory that holds `hancode.config.json` (and the `profiles/` folder).
 *
 * Normally the project root (resolved relative to this source file). When the
 * sidecar is compiled into a standalone executable (`bun build --compile`),
 * `import.meta.url` points into the virtual bunfs filesystem, so the desktop
 * app passes the real directory (Electron's userData) via HANCODE_CONFIG_DIR.
 */
export function getConfigDir(): string {
  if (process.env.HANCODE_CONFIG_DIR) return resolve(process.env.HANCODE_CONFIG_DIR);
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

/**
 * User-level data directory, independent of any workspace: general-chat
 * conversation history, audit log, trash quarantine, and the global rules file
 * live here. Prefer an explicit HANCODE_DATA_DIR; the packaged desktop app
 * reuses HANCODE_CONFIG_DIR (Electron userData); otherwise fall back to the OS
 * data directory.
 */
export function getDataDir(): string {
  if (process.env.HANCODE_DATA_DIR) return resolve(process.env.HANCODE_DATA_DIR);
  if (process.env.HANCODE_CONFIG_DIR) return resolve(process.env.HANCODE_CONFIG_DIR);
  const home = homedir();
  if (platform() === "win32") return resolve(process.env.APPDATA || join(home, "AppData", "Roaming"), "hancode");
  if (platform() === "darwin") return join(home, "Library", "Application Support", "hancode");
  return resolve(process.env.XDG_DATA_HOME || join(home, ".local", "share"), "hancode");
}

/** Path of the global rules file (user-maintained; HanCode never writes it). */
export function getRulesPath(): string {
  return join(getDataDir(), "rules.md");
}

/** Validates a raw config object without writing it (used for profile files). */
export function validateConfigObject(value: Record<string, unknown>): void {
  validateConfigFile(value as ConfigFile);
}

/**
 * Returns the raw config file contents (or `{}` when missing) so the desktop
 * UI can present and edit them. Unknown fields are preserved through
 * writeConfig.
 */
export function readRawConfig(): Record<string, unknown> {
  const path = getConfigPath();
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/**
 * Writes the config file after validating it. `value` is the full config
 * object as edited by the user: unknown fields pass through untouched, known
 * fields are validated by the same parser loadConfig uses.
 */
export function writeConfig(value: Record<string, unknown>): void {
  validateConfigObject(value);
  writeFileSync(getConfigPath(), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readConfigFile(): ConfigFile {
  const path = getConfigPath();
  if (!existsSync(path)) return {};

  const parsed = JSON.parse(readFileSync(path, "utf8")) as ConfigFile;
  validateConfigFile(parsed);
  return parsed;
}

function validateConfigFile(parsed: ConfigFile): void {
  if (parsed.maxTurns !== undefined && (!Number.isInteger(parsed.maxTurns) || parsed.maxTurns <= 0)) {
    throw new Error("hancode.config.json: maxTurns must be a positive integer.");
  }
  if (parsed.compactionThresholdTokens !== undefined && (!Number.isInteger(parsed.compactionThresholdTokens) || parsed.compactionThresholdTokens < 0)) {
    throw new Error("hancode.config.json: compactionThresholdTokens must be a non-negative integer (0 disables compaction).");
  }
  if (parsed.effort !== undefined) parseEffort(parsed.effort);
  if (parsed.thinkingMode !== undefined) parseThinkingMode(parsed.thinkingMode);
  validateVisionConfig(parsed.vision);
  validateStringArray(parsed.web?.allowedDomains, "web.allowedDomains");
  validateStringArray(parsed.web?.blockedDomains, "web.blockedDomains");
  validatePositiveInteger(parsed.web?.search?.maxResults, "web.search.maxResults");
  validatePositiveInteger(parsed.web?.fetch?.timeoutMs, "web.fetch.timeoutMs");
  validatePositiveInteger(parsed.web?.fetch?.maxBytes, "web.fetch.maxBytes");
  validatePositiveInteger(parsed.web?.fetch?.maxChars, "web.fetch.maxChars");
  validatePositiveInteger(parsed.web?.fetch?.cacheTtlMs, "web.fetch.cacheTtlMs");
  if (parsed.web?.search?.adapter !== undefined) parseWebSearchAdapter(parsed.web.search.adapter);
  if (parsed.web?.fetch?.adapter !== undefined) parseWebFetchAdapter(parsed.web.fetch.adapter);
  validateBoolean(parsed.memory?.enabled, "memory.enabled");
  validateBoolean(parsed.memory?.reviewEnabled, "memory.reviewEnabled");
  validatePositiveInteger(parsed.memory?.charLimit, "memory.charLimit");
}

function parseEffort(value: string | undefined): EffortConfig {
  if (value === undefined || value === "") return "auto";
  if (value === "auto" || value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max") return value;
  throw new Error("hancode.config.json: effort must be one of auto, low, medium, high, xhigh, max.");
}

function parseThinkingMode(value: string | undefined): ThinkingMode {
  if (value === undefined || value === "") return "auto";
  if (value === "auto" || value === "adaptive" || value === "budget") return value;
  throw new Error("hancode.config.json: thinkingMode must be one of auto, adaptive, budget.");
}

function parseMemoryConfig(value: MemoryConfigFile | undefined): MemoryConfig {
  return {
    enabled: value?.enabled ?? true,
    charLimit: value?.charLimit ?? DEFAULT_MEMORY_CHAR_LIMIT,
    reviewEnabled: value?.reviewEnabled ?? true,
  };
}

/** Resolves the vision section with baseURL/apiKey falling back to the main values. */
function parseVisionConfig(value: VisionConfigFile | undefined, fallbackBaseURL: string, fallbackApiKey: string): VisionConfig {
  const model = value?.model ?? "";
  return {
    model,
    baseURL: value?.baseURL || fallbackBaseURL,
    apiKey: value?.apiKey || fallbackApiKey,
  };
}

function validateVisionConfig(value: VisionConfigFile | undefined): void {
  if (value === undefined) return;
  validateString(value.model, "vision.model");
  validateString(value.baseURL, "vision.baseURL");
  validateString(value.apiKey, "vision.apiKey");
}

function parseWebConfig(value: WebConfigFile | undefined): WebConfig {
  const enabled = value?.enabled ?? false;
  return {
    enabled,
    allowedDomains: value?.allowedDomains ?? [],
    blockedDomains: value?.blockedDomains ?? [],
    search: {
      enabled: value?.search?.enabled ?? enabled,
      adapter: parseWebSearchAdapter(value?.search?.adapter),
      maxResults: value?.search?.maxResults ?? 8,
      tavilyApiKey: value?.search?.tavilyApiKey ?? process.env.TAVILY_API_KEY ?? "",
      tavilyEndpointUrl: value?.search?.tavilyEndpointUrl || "https://api.tavily.com/search",
      braveApiKey: value?.search?.braveApiKey ?? process.env.BRAVE_SEARCH_API_KEY ?? "",
      searxngEndpointUrl: value?.search?.searxngEndpointUrl || process.env.SEARXNG_ENDPOINT_URL || "",
    },
    fetch: {
      enabled: value?.fetch?.enabled ?? enabled,
      adapter: parseWebFetchAdapter(value?.fetch?.adapter),
      timeoutMs: value?.fetch?.timeoutMs ?? 30_000,
      maxBytes: value?.fetch?.maxBytes ?? 1_000_000,
      maxChars: value?.fetch?.maxChars ?? 60_000,
      cacheTtlMs: value?.fetch?.cacheTtlMs ?? 900_000,
      tavilyApiKey: value?.fetch?.tavilyApiKey ?? value?.search?.tavilyApiKey ?? process.env.TAVILY_API_KEY ?? "",
      tavilyEndpointUrl: value?.fetch?.tavilyEndpointUrl || "https://api.tavily.com/extract",
    },
  };
}

function parseWebSearchAdapter(value: string | undefined): WebSearchAdapterConfig {
  if (value === undefined || value === "") return "tavily";
  if (value === "tavily" || value === "brave" || value === "searxng") return value;
  throw new Error("hancode.config.json: web.search.adapter must be one of tavily, brave, searxng.");
}

function parseWebFetchAdapter(value: string | undefined): WebFetchAdapterConfig {
  if (value === undefined || value === "") return "http";
  if (value === "http" || value === "tavily") return value;
  throw new Error("hancode.config.json: web.fetch.adapter must be one of http, tavily.");
}

function validateString(value: unknown, name: string): void {
  if (value === undefined || value === "") return;
  if (typeof value !== "string") throw new Error(`hancode.config.json: ${name} must be a string.`);
}

function validateStringArray(value: unknown, name: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || item.trim() === "")) {
    throw new Error(`hancode.config.json: ${name} must be an array of non-empty strings.`);
  }
}

function validatePositiveInteger(value: unknown, name: string): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || (value as number) <= 0) {
    throw new Error(`hancode.config.json: ${name} must be a positive integer.`);
  }
}

function validateBoolean(value: unknown, name: string): void {
  if (value === undefined) return;
  if (typeof value !== "boolean") {
    throw new Error(`hancode.config.json: ${name} must be a boolean.`);
  }
}
