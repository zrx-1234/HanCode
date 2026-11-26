import type Anthropic from "@anthropic-ai/sdk";
import type { WebConfig } from "../config";
import type { AgentMode, ToolContext, ToolExecutionResult } from "../agent/types";
import { errorToMessage } from "../utils/errors";
import { agentTool } from "./agent";
import { bashTool } from "./bash";
import { deleteFileTool } from "./deleteFile";
import { editFileTool } from "./editFile";
import { listFilesTool } from "./listFiles";
import { memoryTool } from "./memory";
import { readFileTool } from "./readFile";
import { runCommandTool } from "./runCommand";
import { screenshotTool } from "./screenshot";
import { searchTextTool } from "./searchText";
import { skillTool } from "./skill";
import { webFetchTool } from "./webFetch";
import { webSearchTool } from "./webSearch";
import { writeFileTool } from "./writeFile";

const baseTools = [skillTool, agentTool, readFileTool, listFilesTool, searchTextTool, editFileTool, writeFileTool, deleteFileTool, runCommandTool, bashTool, screenshotTool, memoryTool];
const webTools = [webSearchTool, webFetchTool];

/** Tools that mutate files or capture the screen: never offered in chat mode. */
const WORKSPACE_ONLY_TOOLS = new Set(["edit_file", "write_file", "delete_file", "screenshot"]);

function filterByAllowedTools(tools: typeof baseTools, allowedTools?: string[]) {
  if (!allowedTools) return tools;
  const allowed = new Set(allowedTools);
  return tools.filter(tool => allowed.has(tool.definition.name));
}

export function getTools(web: WebConfig, allowedTools?: string[], mode: AgentMode = "workspace") {
  const scoped = mode === "chat" ? baseTools.filter(tool => !WORKSPACE_ONLY_TOOLS.has(tool.definition.name)) : baseTools;
  const tools = web.enabled ? [...scoped, ...webTools] : scoped;
  return filterByAllowedTools(tools, allowedTools);
}

export function getAllToolNames(web: WebConfig, mode: AgentMode = "workspace"): string[] {
  return getTools(web, undefined, mode).map(tool => tool.definition.name);
}

export function getToolDefinitions(web: WebConfig, allowedTools?: string[], mode: AgentMode = "workspace"): Anthropic.Tool[] {
  return getTools(web, allowedTools, mode).map(tool => tool.definition);
}

export async function executeTool(name: string, input: unknown, ctx: ToolContext): Promise<ToolExecutionResult> {
  const tool = getTools(ctx.web, ctx.allowedTools, ctx.mode ?? "workspace").find(candidate => candidate.definition.name === name);
  if (!tool) return { content: `Unknown or disabled tool: ${name}`, isError: true };

  try {
    return await tool.execute(input, ctx);
  } catch (error) {
    return { content: errorToMessage(error), isError: true };
  }
}