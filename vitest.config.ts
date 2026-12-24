import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Only catches a hang: no test measures how fast the computer is.
    testTimeout: 180_000,
    hookTimeout: 60_000,
    setupFiles: ["test/setup.ts"],
  },
});
