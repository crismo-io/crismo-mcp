# @crismo-io/cli

The `crismo` command line tool for [Crismo](https://www.crismo.io): manage BPMN 2.0 diagrams, value chains, dictionaries, attributes, share links and milestones in your Crismo workspace from the terminal or from scripts.

```bash
npx @crismo-io/cli --help
# or install globally
npm install -g @crismo-io/cli
crismo auth profile add --key crismo_XXXX_your_api_key
crismo list
crismo get <diagramId> --dsl
```

Authenticate with `crismo auth profile add --key <key>` (stores a profile on disk) or the `CRISMO_API_KEY` environment variable. Create the key in Crismo under **Settings > API keys**.

Full command reference: [crismo.io/docs/cli](https://www.crismo.io/docs/cli). For AI assistants, use the MCP server [`@crismo-io/mcp`](https://www.npmjs.com/package/@crismo-io/mcp).

Requires Node.js 20 or later. MIT licensed. Source: [github.com/crismo-io/crismo-mcp](https://github.com/crismo-io/crismo-mcp).
