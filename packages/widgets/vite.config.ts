import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';
import { appendFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.dirname(fileURLToPath(import.meta.url));

const tagNameMap = `
declare global {
    interface HTMLElementTagNameMap {
        'yorkie-comments': YorkieComments;
        'yorkie-counter': YorkieCounter;
    }
}
`;

/**
 * A small ES entry for `<script type="module">` that defines the element and
 * renders its shell, plus one hashed chunk with the SDK that the entry
 * imports on demand. Unlike `@yorkie-js/react`, the SDK is bundled in, so the
 * install stays one tag. `index.html` is the dev page; `vite build` in library
 * mode ignores it.
 */
export default defineConfig({
  root,
  // One rolled-up declaration file for the public API; the SDK's types stay
  // out of it, since the SDK is bundled rather than a dependency. API
  // Extractor drops `declare global`, so the tag-name map from index.ts is
  // appended after the rollup.
  plugins: [
    dts({
      rollupTypes: true,
      include: ['src'],
      afterBuild: () =>
        appendFileSync(
          path.resolve(root, 'dist/yorkie-js-widgets.d.ts'),
          tagNameMap,
        ),
    }),
  ],
  build: {
    lib: {
      entry: path.resolve(root, 'src/index.ts'),
      formats: ['es'],
      fileName: () => 'yorkie-js-widgets.js',
    },
    rollupOptions: {
      output: { chunkFileNames: '[name]-[hash].js' },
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
