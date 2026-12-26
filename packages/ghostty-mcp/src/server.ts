/**
 * MCP server — thin wrapper over core/terminals.
 * Started via `ghostty-mcp serve`.
 *
 * Every tool's input is a strict object. Its JSON Schema says `additionalProperties: false` (the SDK converts zod 4
 * schemas with zod's own `toJSONSchema`, `io: "input"`), and an argument a tool does not take is refused, not dropped.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import packageInfo from "../package.json" with { type: "json" };
import {
  listTerminals,
  readTerminal,
  sendCommand,
  pasteText,
  spawnTerminal,
  performAction,
  workspace,
} from "./core/index.js";

export async function startServer() {
  const server = new McpServer({
    name: "ghostty-mcp",
    version: packageInfo.version,
  });

  server.registerTool(
    "list_terminals",
    {
      description: "List all Ghostty terminal surfaces with their state: id, pid, tty, working directory, and title.",
      inputSchema: z.strictObject({}),
    },
    async () => {
      const terminals = await listTerminals();
      return { content: [{ type: "text", text: JSON.stringify(terminals, null, 2) }] };
    },
  );

  server.registerTool(
    "read_terminal",
    {
      description:
        "Read a terminal by ID without selecting it. Uses Ghostty screen export and overwrites the system clipboard with its temporary file path.",
      inputSchema: z.strictObject({
        terminalId: z.string().describe("Terminal ID from list_terminals"),
        scope: z.enum(["screen", "scrollback"]).default("screen"),
      }),
    },
    async ({ terminalId, scope }) => {
      const content = await readTerminal(terminalId, scope);
      return { content: [{ type: "text", text: content }] };
    },
  );

  server.registerTool(
    "send_command",
    {
      description:
        "Submit text line by line, pressing Enter after each line. The final line is submitted even without a newline.",
      inputSchema: z.strictObject({
        terminalId: z.string().describe("Terminal ID"),
        text: z.string().describe("Text to input"),
      }),
    },
    async ({ terminalId, text }) => {
      await sendCommand(terminalId, text);
      return { content: [{ type: "text", text: `Sent to ${terminalId}` }] };
    },
  );

  server.registerTool(
    "spawn_terminal",
    {
      description:
        "Create a terminal window, tab, or split. May change focus and activate Ghostty; no background-creation guarantee. Returns an ID, not proof of process readiness.",
      inputSchema: z.strictObject({
        type: z.enum(["window", "tab", "split"]).default("window"),
        direction: z.enum(["right", "left", "down", "up"]).optional(),
        command: z
          .string()
          .describe("Direct command replacement; does not initialize an interactive shell PATH")
          .optional(),
        initialInput: z
          .string()
          .describe("Startup input to the configured shell; mutually exclusive with command. No readiness guarantee.")
          .optional(),
        targetWindowId: z.string().describe("Target window for type=tab; defaults to front window").optional(),
        cwd: z.string().optional(),
        targetTerminalId: z.string().optional(),
      }),
    },
    async (opts) => {
      const id = await spawnTerminal(opts);
      return { content: [{ type: "text", text: `Created. Terminal ID: ${id}` }] };
    },
  );

  server.registerTool(
    "perform_action",
    {
      description:
        "Request a Ghostty action. Acceptance does not verify completion. Use change_tab for verified rename/select/close.",
      inputSchema: z.strictObject({
        action: z.string().describe("Ghostty action string"),
        terminalId: z.string().optional(),
      }),
    },
    async ({ action, terminalId }) => {
      const result = await performAction(action, terminalId);
      return {
        content: [
          {
            type: "text",
            text: `Action requested; postcondition not verified. Ghostty returned: ${result || "no result"}`,
          },
        ],
      };
    },
  );

  server.registerTool(
    "inspect_layout",
    {
      description:
        "Inspect windows, named tabs, their order/selection and terminal membership. Split geometry is unavailable in the public API; this is not a restorable layout checkpoint.",
      inputSchema: z.strictObject({}),
    },
    async () => ({ content: [{ type: "text", text: JSON.stringify(await workspace.inspect(), null, 2) }] }),
  );

  server.registerTool(
    "change_tab",
    {
      description:
        "Rename, select, or close a tab by stable ID and verify its observable postcondition. Select changes focus. Close can change focus, terminates processes in the tab, and may require Ghostty confirmation. An unverified receipt must not be blindly retried.",
      // A plain union, so the schema is `anyOf`: zod 4 writes a discriminated union as `oneOf`, which some clients'
      // schema subsets leave out. The `type` literals tell the branches apart either way.
      inputSchema: z.strictObject({
        change: z.union([
          z.strictObject({ type: z.literal("rename"), tabId: z.string(), title: z.string() }),
          z.strictObject({ type: z.literal("select"), tabId: z.string() }),
          z.strictObject({ type: z.literal("close"), tabId: z.string() }),
        ]),
      }),
    },
    async ({ change }) => {
      const receipt = await workspace.change(change);
      return {
        isError: receipt.status === "unverified",
        content: [{ type: "text", text: JSON.stringify(receipt, null, 2) }],
      };
    },
  );

  server.registerTool(
    "paste_text",
    {
      description:
        "Paste text without an appended Enter key. The receiving application controls paste behavior; multiline input is not guaranteed inert in every shell.",
      inputSchema: z.strictObject({ terminalId: z.string(), text: z.string() }),
    },
    async ({ terminalId, text }) => {
      await pasteText(terminalId, text);
      return { content: [{ type: "text", text: "Paste delivered; no Enter key appended." }] };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
