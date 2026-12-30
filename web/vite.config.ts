import { defineConfig } from 'vite'
// Keep KaTeX fonts on the local origin. The shell forbids data: fonts.
export default defineConfig({
  build: {
    assetsInlineLimit: 0,
    license: { fileName: 'THIRD-PARTY.md' },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react-runtime', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'formulas', test: /node_modules[\\/]katex[\\/]/ },
          ],
        },
      },
    },
  },
})
