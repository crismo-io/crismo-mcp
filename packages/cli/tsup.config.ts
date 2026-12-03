import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/bin/crismo.ts'],
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  external: ['commander'],
  // @crismo/cloud is a private workspace package (never published to npm), so it
  // MUST be bundled into the dist — otherwise `npx @crismo-io/cli` tries to install
  // an unresolvable `@crismo/cloud@workspace:*` and the CLI won't run. Mirrors the
  // @crismo-io/mcp build. See RELEASING.md.
  noExternal: ['@crismo/cloud'],
  banner: {
    js: '',
  },
});
