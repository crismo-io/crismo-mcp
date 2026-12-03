# Crismo MCP server and CLI

[![npm: @crismo-io/mcp](https://img.shields.io/npm/v/@crismo-io/mcp?label=%40crismo-io%2Fmcp)](https://www.npmjs.com/package/@crismo-io/mcp)
[![npm: @crismo-io/cli](https://img.shields.io/npm/v/@crismo-io/cli?label=%40crismo-io%2Fcli)](https://www.npmjs.com/package/@crismo-io/cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

Let AI agents and scripts work with your process knowledge in [Crismo](https://www.crismo.io): read and edit BPMN 2.0 diagrams, value chains, dictionaries, attributes, share links and milestones from Claude, Cursor, Cline, Zed or the terminal.

Crismo stores processes as structured models (roles, conditions, sequences, handoffs), so an assistant works on a real process graph instead of loose documents, and every answer links back to the visual model.

| Package | npm | What it is |
|---|---|---|
| [`packages/mcp`](./packages/mcp) | [`@crismo-io/mcp`](https://www.npmjs.com/package/@crismo-io/mcp) | [MCP](https://modelcontextprotocol.io) server for AI assistants |
| [`packages/cli`](./packages/cli) | [`@crismo-io/cli`](https://www.npmjs.com/package/@crismo-io/cli) | `crismo` command line tool for the same operations |
| [`packages/cloud`](./packages/cloud) | bundled, not published | HTTP client, credential storage and API types |

## Quick start: MCP server

Create an API key in Crismo (**Settings > API keys**), then add the server to your MCP host, for example Claude Desktop:

```json
{
  "mcpServers": {
    "crismo": {
      "command": "npx",
      "args": ["-y", "@crismo-io/mcp"],
      "env": { "CRISMO_API_KEY": "crismo_XXXX_your_api_key" }
    }
  }
}
```

Then ask things like "Which roles are involved in our order-to-cash process?" or "Add an approval step after the credit check". Details: [crismo.io/mcp](https://www.crismo.io/mcp) and the [MCP docs](https://www.crismo.io/docs/mcp).

## Quick start: CLI

```bash
npx @crismo-io/cli auth profile add --key crismo_XXXX_your_api_key
npx @crismo-io/cli list              # list diagrams
npx @crismo-io/cli get <id> --dsl    # read a diagram
```

See the [CLI docs](https://www.crismo.io/docs/cli).

## What you can do

- **Diagrams**: list, read (BPMN XML or a compact DSL), create, patch and delete BPMN 2.0 diagrams
- **Process links**: connect a task to the sub-process diagram that details it
- **Value chains**: organise diagrams into core and support segments
- **Dictionaries and attributes**: shared terminology and metadata on elements
- **Share links and milestones**: publish read-only views, create and compare versions

No Crismo workspace yet? The [free BPMN tool](https://www.crismo.io/free-bpmn-tool) and the free converters ([draw.io to BPMN](https://www.crismo.io/convert/drawio-to-bpmn), [Visio to BPMN](https://www.crismo.io/convert/visio-to-bpmn)) need no account.

## Develop

```bash
pnpm install
pnpm build    # builds cloud, cli and mcp
pnpm test
node packages/cli/dist/bin/crismo.js --help
```

Requires Node.js 20 or later.

## Privacy

`@crismo-io/mcp` reports failed and very slow tool calls (never arguments, results or keys) to help fix errors. Turn it off with `CRISMO_TELEMETRY=0` or `DO_NOT_TRACK=1`. Details in [packages/mcp/README.md](./packages/mcp/README.md#error-reporting).

## Contributing

This repository is a read-only export of Crismo's internal repository. Issues and pull requests are welcome; accepted changes are applied upstream and appear here with the next sync. Security reports: contact@crismo.io.

## License

[MIT](./LICENSE) © Crismo GmbH
