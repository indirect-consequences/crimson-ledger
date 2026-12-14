import { defineConfig } from "vitest/config";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const version = readFileSync(resolve(__dirname, "..", "VERSION"), "utf8").trim();

// Multi-page build: one HTML file per Overwolf window. Relative base so overwolf-extension:// URLs work.
export default defineConfig({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(version) },
  build: {
    outDir: "dist/app",
    emptyOutDir: true,
    target: "chrome120",
    sourcemap: false,
    rollupOptions: {
      input: {
        background: resolve(__dirname, "background.html"),
        desktop: resolve(__dirname, "desktop.html"),
      },
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/core/**", "src/net/**", "src/scout/**", "src/ledger/**"],
      thresholds: { lines: 85, functions: 85, branches: 80, statements: 85 },
    },
  },
});
