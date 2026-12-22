import { defaultClientConditions, defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';

// The onnxruntime build transformers.js uses for both WebGPU and CPU. Resolved from
// transformers because it pins its own version, and the glue and wasm must match it.
const requireFromTransformers = createRequire(
  createRequire(import.meta.url).resolve('@huggingface/transformers'),
);
const ortGlue = requireFromTransformers.resolve(
  'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs',
);

/**
 * Gzip the wasm once per version: raw, it is over Cloudflare's 25 MiB asset limit.
 * Not named `.gz`, which servers send as Content-Encoding and browsers then unpack.
 */
function gzippedOrtWasm(): string {
  const wasm = fs.readFileSync(ortGlue.replace(/\.mjs$/, '.wasm'));
  const hash = createHash('sha256').update(wasm).digest('hex').slice(0, 16);
  const dir = path.resolve(import.meta.dirname, 'node_modules/.cache/ptscribe');
  const out = path.join(dir, `ort-asyncify-${hash}.wasmgz`);
  if (!fs.existsSync(out)) {
    fs.mkdirSync(dir, { recursive: true });
    // Rename into place so an interrupted write is never mistaken for a finished one.
    const tmp = `${out}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, gzipSync(wasm, { level: 9 }));
    fs.renameSync(tmp, out);
  }
  return out;
}

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'pwa-192x192.png', 'pwa-512x512.png'],
      manifest: {
        name: 'PTScribe',
        short_name: 'PTScribe',
        description: 'PT session notes, transcription, and AI-generated SOAP notes',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // ML assets are too large to precache (~20MB); handle via runtime caching
        // Limit raised to cover the current monolithic bundle (H10 code splitting will lower it)
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        globIgnores: ['**/*.onnx', '**/*.wasm', '**/ort-wasm-simd-threaded*.mjs'],
        navigateFallback: 'index.html',
        // Navigations to the Worker (magic links) must not get the cached SPA.
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // Never cache AI/transcription API calls
            urlPattern: /\/api\/.*/,
            handler: 'NetworkOnly',
          },
          {
            // ML assets: cache after first load, reuse across sessions.
            // No maxAgeSeconds — the runtime must never time-expire (Workbox's
            // expiration plugin purges proactively, independent of storage
            // pressure). Files are content-hashed, so a stale entry is benign;
            // maxEntries LRU bounds the store. See ADR-0002.
            urlPattern: /\.(onnx|wasm|wasmgz)$|ort-wasm-simd-threaded.*\.mjs$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'ml-assets',
              expiration: { maxEntries: 10 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'google-fonts-stylesheets' },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-webfonts',
              expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  optimizeDeps: {
    exclude: ['@huggingface/transformers', 'ort-asyncify.mjs?url'],
  },
  resolve: {
    // Without this, onnxruntime's bundled entry makes Vite emit its raw wasm too.
    conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions],
    alias: {
      'ort-asyncify.mjs?url': `${ortGlue}?url`,
      'ort-asyncify.wasmgz?url': `${gzippedOrtWasm()}?url`,
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 8080,
    strictPort: false,
    // Mirror the Worker's cross-origin isolation headers (worker/index.ts) so
    // `crossOriginIsolated` — and therefore multi-threaded onnxruntime — is true
    // in dev too. Without this, dev and prod take different code paths through
    // ort and any dev timing measurement says nothing about prod.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          // ML/audio stack — only loaded when Session page is visited
          if (
            id.includes('@huggingface/transformers') ||
            id.includes('onnxruntime-web') ||
            id.includes('@ricky0123/vad-web') ||
            id.includes('soundtouchjs')
          )
            return 'vendor-ml';
          // PDF rendering — also session-page only
          if (id.includes('@react-pdf')) return 'vendor-pdf';
          // Rich-text editor
          if (id.includes('@tiptap') || id.includes('tiptap-markdown')) return 'vendor-editor';
        },
      },
    },
  },
});
