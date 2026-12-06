import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerPrompts } from "./prompts";
import { registerTools, type ToolDeps } from "./tools";

export const SERVER_NAME = "cutroom";
export const SERVER_VERSION = "0.1.0";

const INSTRUCTIONS = `cutroom is a video review tool. People leave timestamped notes on videos; this server lets you read those notes and look at the exact frames they are about.

Typical flow: list_projects -> list_videos -> list_comments (open notes) -> get_frame at each note's timestamp. get_inbox shows new open notes across everything. Everything here is read-only: you can't reply to notes, resolve them or upload videos yet. Ids come from earlier results; never invent them. The prompt address_review_notes walks the whole loop for one video.`;

/** One MCP server for one request, acting as the user whose key made it. */
export function createMcpServer(deps: ToolDeps) {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );
  registerTools(server, deps);
  registerPrompts(server);
  return server;
}
