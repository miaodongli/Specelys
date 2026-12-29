import { defineConfig } from 'vite'
// Keep KaTeX fonts on the local origin. The shell forbids data: fonts.
export default defineConfig({
  build: {
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        codeSplitting: { groups: [{ name: 'formulas', test: /node_modules[\\/]katex[\\/]/ }] },
      },
    },
  },
})
