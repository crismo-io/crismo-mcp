import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/bin/crismo-mcp.ts'],
  format: ['esm'],
  dts: false,
  clean: true,
  sourcemap: true,
  external: [
    '@modelcontextprotocol/sdk',
    'zod',
  ],
  // @crismo/cloud is a private workspace package (never published to npm), so
  // it MUST be bundled into the dist — otherwise `npx @crismo-io/mcp` tries to
  // install an unresolvable `@crismo/cloud@workspace:*` and the server won't
  // boot. This matches how 0.3.0 was built. See packages/mcp/PUBLISHING.md.
  noExternal: ['@crismo/cloud'],
});
