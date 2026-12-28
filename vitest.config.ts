import { defineConfig, mergeConfig } from 'vitest/config'
import { sharedConfig } from './vitest.shared.ts'

// Every suite runs without Docker: SQLite (`node:sqlite`, through the framework's real driver) and
// PGlite (real PostgreSQL in WebAssembly) run in process; the HTTP tests boot a real Application.
export default mergeConfig(
  sharedConfig,
  defineConfig({
    test: {
      // PGlite boots a real PostgreSQL per suite; on a loaded machine (a shared laptop, a busy CI
      // runner) one RLS test took 36 s, so 30 s was too tight. A hung test still fails, later.
      testTimeout: 90_000,
      hookTimeout: 90_000,
    },
  }),
)
