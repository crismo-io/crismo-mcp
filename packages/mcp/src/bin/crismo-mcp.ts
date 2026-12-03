#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { setUserAgent, loadCredentials } from '@crismo/cloud';
import { createServer } from '../server.js';
import { initTelemetry, installCrashHandlers, mcpVersion } from '../telemetry.js';

// Identify ourselves to the API (its error reporting groups by client/version).
setUserAgent(`crismo-mcp/${mcpVersion()}`);

// Opt-out error reporting for failed tool calls (CRISMO_TELEMETRY=0 to disable).
initTelemetry({
  credentials: async () => {
    const c = await loadCredentials();
    return { environment: c?.environment, apiKey: c?.apiKey };
  },
});
installCrashHandlers();

const server = createServer();
const transport = new StdioServerTransport();
await server.connect(transport);
