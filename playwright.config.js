import { defineConfig } from "@playwright/test";

const PORT = 8765;

// Interface tests drive the installed Google Chrome against a private server instance.
export default defineConfig({
  testDir: "tests/ui",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: `http://127.0.0.1:${PORT}/`, channel: "chrome" },
  webServer: {
    command: "node server.mjs",
    // Without ugpdf, downloads stay switched off, so no test reaches Ultimate Guitar.
    env: { PORT: String(PORT), HOST: "127.0.0.1", UGPDF: "ugpdf-not-installed" },
    url: `http://127.0.0.1:${PORT}/api/status`,
    reuseExistingServer: false,
  },
});
