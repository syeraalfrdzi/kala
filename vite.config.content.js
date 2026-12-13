import { defineConfig } from 'vite';

// Build #3: the content script. Must be an IIFE - MV3 content scripts do not
// support ES module imports.
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome110',
    rollupOptions: {
      input: { content: 'src/content/heartbeat.js' },
      output: {
        format: 'iife',
        entryFileNames: '[name].js',
        inlineDynamicImports: true
      }
    }
  }
});
