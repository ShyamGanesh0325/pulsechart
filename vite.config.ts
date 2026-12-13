import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  root: command === 'serve' ? resolve(__dirname, 'demo') : __dirname,
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      name: 'PulseChart',
      formats: ['es', 'iife'],
      fileName: (format) => (format === 'es' ? 'pulsechart.js' : 'pulsechart.iife.js'),
    },
  },
}));
