import { defineConfig } from 'vite';
import { builtinModules } from 'module';

export default defineConfig(({ mode }) => ({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    lib: { entry: 'src/index.ts', formats: ['cjs'], fileName: () => 'index.js' },
    rollupOptions: {
      external: ['electron', ...builtinModules, ...builtinModules.map(m => `node:${m}`)],
    },
    target: 'node20',
    minify: false,
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(mode),
  },
}));
