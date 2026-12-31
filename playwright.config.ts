import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/meeting.test.ts",
  outputDir: "./output/playwright/test-results",
  forbidOnly: Boolean(process.env.CI),
  workers: 2,
  fullyParallel: true,
  use: {
    ...devices["Desktop Chrome"],
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    },
    trace: "retain-on-failure",
  },
});
