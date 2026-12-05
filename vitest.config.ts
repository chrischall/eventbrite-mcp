import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

// The fleet preset: vitest's default excludes plus `.claude/**` (agent
// worktrees), and v8 coverage. This repo enforces no coverage thresholds.
export default defineFleetConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
    },
  },
});
