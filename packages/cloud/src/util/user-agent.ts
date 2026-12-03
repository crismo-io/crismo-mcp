/**
 * User-Agent sent with every Crismo Cloud API request.
 *
 * Each consumer sets its own product token at startup (`crismo-mcp/0.7.0`,
 * `crismo-cli/0.6.0`), so the API's error reporting can tell which client and
 * which VERSION produced a failure. Before this, every MCP and CLI request
 * arrived as plain `node`, so a broken release was indistinguishable from a
 * fixed one in the server logs.
 */
let userAgent = 'crismo-cloud';

export function setUserAgent(product: string): void {
  userAgent = `${product} (node ${process.version}; ${process.platform})`;
}

export function getUserAgent(): string {
  return userAgent;
}
