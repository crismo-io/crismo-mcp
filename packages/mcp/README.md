# @crismo-io/mcp

MCP server for [Crismo](https://www.crismo.io/mcp): read and edit BPMN diagrams, value chains, dictionaries, attributes, share links and milestones in your Crismo workspace from Claude, Cursor or any MCP host.

## Setup

Create an API key in Crismo (**Settings → API keys**), then add the server to your MCP host:

```json
{
  "mcpServers": {
    "crismo": {
      "command": "npx",
      "args": ["-y", "@crismo-io/mcp"],
      "env": { "CRISMO_API_KEY": "crismo_..." }
    }
  }
}
```

Diagrams are read and written as complete BPMN 2.0 XML: `crismo_get_diagram` → edit → `crismo_patch_diagram`. `crismo_create_diagram` stores XML 1:1, so it also copies a diagram between workspaces.

## Error reporting

To find and fix problems that never reach our servers (credential errors, timeouts, network failures, slow calls), the server reports **failed and very slow tool calls** to Crismo's error tracker (Sentry, EU region).

**Turn it off** with either environment variable:

```json
"env": { "CRISMO_API_KEY": "crismo_...", "CRISMO_TELEMETRY": "0" }
```

`DO_NOT_TRACK=1` is honoured too. Reporting is also off in CI and test runs. A one-line notice on stderr at startup shows whether it is on.

**What is sent:** the tool name, error type (HTTP / network / timeout / credentials / other), HTTP status, a sanitised error message, stack frames with file names only, the MCP, Node and OS versions, the API environment, a one-way hash of your workspace id, and a duration bucket.

**What is never sent:** tool arguments or results (diagram XML, names, attribute values, comments), API keys, file paths, hostnames, email addresses, or anything from successful calls.

## Requirements

Node.js 20 or later.
