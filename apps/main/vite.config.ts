import { defineConfig } from 'vite';
import { builtinModules } from 'module';

// Externalize only modules that MUST be external at runtime:
//   - electron + Node builtins (the Electron runtime supplies these).
//   - Native modules with .node bindings (Vite cannot bundle them).
//   - Bulky deps whose own loader finds internal files at runtime (Playwright
//     has a bundled Chromium + JS loader that must stay on disk).
// Pure-JS libraries (marked, linkedom) are BUNDLED so Vite transforms their
// ESM sources to CJS. Externalizing an ESM-only package here produces a
// require()-of-ESM error at startup — see marked v18+.
const NATIVE_EXTERNALS = [
  'better-sqlite3',
  'keytar',
  'playwright',
  'playwright-core',
  '@anthropic-ai/claude-agent-sdk',
];

export default defineConfig(({ mode }) => ({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    lib: { entry: 'src/index.ts', formats: ['cjs'], fileName: () => 'index.js' },
    rollupOptions: {
      external: [
        'electron',
        ...builtinModules,
        ...builtinModules.map(m => `node:${m}`),
        ...NATIVE_EXTERNALS,
      ],
    },
    target: 'node20',
    minify: false,
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(mode),
  },
}));
