import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { compression } from 'vite-plugin-compression2';

// Preserve the browser's Host and Origin together for the panel's same-origin check.
const panelProxy = { target: 'http://127.0.0.1:18080', ws: true };

// https://vite.dev/config/
export default defineConfig({
  // Relative assets resolve against the panel's injected root <base href="/">.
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
    // Both dev mounts use the default entrance, including the first login without cookies.
    proxy: {
      '/api': { ...panelProxy, rewrite: (path) => '/armilore' + path },
      '/armilore/api': panelProxy,
    },
  },
});
