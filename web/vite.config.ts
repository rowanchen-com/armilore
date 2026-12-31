import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { compression } from 'vite-plugin-compression2';

// https://vite.dev/config/
export default defineConfig({
  // Relative asset URLs: the panel is served under a configurable security entrance
  // (`/<entrance>/`) and the backend injects the matching `<base href>`.
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    compression({
      algorithms: ['gzip'],
      exclude: [/index\.html$/],
      deleteOriginalAssets: true,
    }),
  ],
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
    rolldownOptions: {
      output: {
        // Long-lived vendor chunks; pages are split per route by the lazy imports in app.tsx.
        codeSplitting: {
          groups: [
            // Startup uses each language's native name. Share one small request, then
            // fetch only the selected language's full dictionary on demand.
            { name: 'locale-common', test: /[\\/]locales[\\/][^\\/]+[\\/]common\.ts$/ },
            {
              name: 'react',
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/,
            },
            {
              name: 'ui',
              test: /[\\/]node_modules[\\/](@radix-ui|radix-ui|@floating-ui|cmdk|sonner)[\\/]/,
            },
            { name: 'echarts', test: /[\\/]node_modules[\\/](echarts|zrender)[\\/]/ },
            { name: 'xterm', test: /[\\/]node_modules[\\/]@xterm[\\/]/ },
            { name: 'codemirror', test: /[\\/]node_modules[\\/](@codemirror|@lezer|codemirror)[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // Keep the local proxy aligned with the documented development listener.
    proxy: {
      '/armilore/api': {
        target: 'http://127.0.0.1:18080',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
