import { defineConfig } from 'vite';

// Build #2: the MV3 service worker. Built as a separate ES module so it never
// gets bundled together with React.
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome110',
    rollupOptions: {
      input: { background: 'src/background/index.ts' },
      output: {
        format: 'es',
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name].js'
      }
    }
  }
});
