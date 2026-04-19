import { defineConfig } from 'vite';
import { builtinModules } from 'module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
const runtimeDeps = Object.keys(pkg.dependencies ?? {});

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
        ...runtimeDeps,
      ],
    },
    target: 'node20',
    minify: false,
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(mode),
  },
}));
