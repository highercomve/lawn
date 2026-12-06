// Connects to a running cutroom MCP server with the official MCP client, lists
// its tools and prompts, and optionally calls one tool. For checking a local or
// deployed server by hand.
//
//   MCP_URL=http://127.0.0.1:3000/mcp CUTROOM_API_KEY=cr_live_... bun run smoke
//   bun run smoke list_projects
//   bun run smoke get_frame '{"videoId":"...","timestampSeconds":12}'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { writeFileSync } from "node:fs";

const url = process.env.MCP_URL ?? "http://127.0.0.1:3000/mcp";
const apiKey = process.env.CUTROOM_API_KEY;
if (!apiKey) {
  console.error("Set CUTROOM_API_KEY to a cr_live_ key.");
  process.exit(1);
}

const client = new Client({ name: "cutroom-smoke", version: "0.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
  }),
);

const { tools } = await client.listTools();
console.log("tools:", tools.map((tool) => tool.name).join(", "));
const { prompts } = await client.listPrompts();
console.log("prompts:", prompts.map((prompt) => prompt.name).join(", "));

const [name, rawArgs] = process.argv.slice(2);
if (name) {
  const result = await client.callTool({
    name,
    arguments: rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : {},
  });
  const content = (result.content ?? []) as Array<{
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
  }>;
  let imageCount = 0;
  for (const block of content) {
    if (block.type === "image" && block.data) {
      const file = `frame-${++imageCount}.jpg`;
      writeFileSync(file, Buffer.from(block.data, "base64"));
      console.log(`image (${block.mimeType}) saved to ${file}`);
    } else {
      console.log(block.text);
    }
  }
  if (result.isError) process.exitCode = 1;
}
await client.close();
