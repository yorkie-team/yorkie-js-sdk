import { globalIgnores } from 'eslint/config';
import prettierPlugin from 'eslint-plugin-prettier';
import baseConfig from '../../eslint.config.mjs';

const eslintConfig = [
  ...baseConfig,
  // The root config only matches TypeScript and plain JS; take in JSX too,
  // with the browser globals this example uses (`globals` is not a
  // dependency of the repo).
  {
    files: ['**/*.jsx'],
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      globals: Object.fromEntries(
        [
          'window',
          'document',
          'performance',
          'requestAnimationFrame',
          'cancelAnimationFrame',
          'setInterval',
          'clearInterval',
          'HTMLElement',
        ].map((name) => [name, 'readonly']),
      ),
    },
  },
  {
    plugins: {
      prettier: prettierPlugin,
    },
    rules: {
      'prettier/prettier': 'error',
      'jsdoc/require-jsdoc': 'off',
    },
  },
  globalIgnores(['dist/*']),
];

export default eslintConfig;
