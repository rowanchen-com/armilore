import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vite.dev/config/
export default defineConfig({
  // Relative asset URLs: the panel is served under a configurable security entrance
  // (`/<entrance>/`) and the backend injects the matching `<base href>`.
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    // Embedded into the Rust binary at compile time by rust-embed (see src/http/spa.rs).
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        // Long-lived vendor chunks; pages are split per route by the lazy imports in app.tsx.
        manualChunks(id) {
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/.test(id)) {
            return 'react';
          }
          if (/[\\/]node_modules[\\/](@radix-ui|radix-ui|@floating-ui|cmdk|sonner)[\\/]/.test(id)) {
            return 'ui';
          }
          if (/[\\/]node_modules[\\/](echarts|zrender)[\\/]/.test(id)) {
            return 'echarts';
          }
          if (/[\\/]node_modules[\\/]@xterm[\\/]/.test(id)) {
            return 'xterm';
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    // `armilore serve --dev` listens on 127.0.0.1:18080 with the fixed `armilore` entrance.
    proxy: {
      '/armilore/api': {
        target: 'http://127.0.0.1:18080',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
