import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Build #1: the UI pages (popup + dashboard). The only build that empties
// dist/ and copies public/ (manifest, icons, block page) into it.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome110',
    rollupOptions: {
      input: {
        popup: 'popup.html',
        dashboard: 'dashboard.html'
      }
    }
  }
});
