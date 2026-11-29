import { defineConfig } from 'vitest/config'

const integration = process.env.INTEGRATION === '1'

export default defineConfig({
  test: {
    include: integration ? ['packages/*/src/**/*.integration.test.ts'] : ['packages/*/src/**/*.test.ts'],
    exclude: integration ? [] : ['**/*.integration.test.ts', '**/node_modules/**'],
  },
})
