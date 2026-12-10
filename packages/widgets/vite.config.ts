import { defineConfig } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.dirname(fileURLToPath(import.meta.url));

/**
 * One self-contained ES module for `<script type="module">`. Unlike
 * `@yorkie-js/react`, the SDK is bundled in, so the install stays one tag.
 * `index.html` is the dev page; `vite build` in library mode ignores it.
 */
export default defineConfig({
  root,
  build: {
    lib: {
      entry: path.resolve(root, 'src/index.ts'),
      formats: ['es'],
      fileName: () => 'yorkie-js-widgets.js',
    },
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
    target: 'es2020',
    outDir: 'dist',
    sourcemap: true,
    minify: 'esbuild',
    emptyOutDir: true,
  },
  resolve: {
    alias: [
      {
        find: '@yorkie-js/sdk/src',
        replacement: path.resolve(root, '../sdk/src'),
      },
      {
        find: /^@yorkie-js\/sdk$/,
        replacement: path.resolve(root, '../sdk/src/yorkie.ts'),
      },
    ],
  },
});
