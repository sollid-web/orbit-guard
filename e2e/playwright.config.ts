import { defineConfig, devices } from "@playwright/test"

const PORT = 5180

export default defineConfig({
	testDir: "./tests",
	reporter: "list",
	forbidOnly: !!process.env.CI,
	use: {
		...devices["Desktop Chrome"],
		baseURL: `http://localhost:${PORT}`,
		// Set this to use a Chromium that is already installed.
		launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
	},
	webServer: {
		command: `npx vite --port ${PORT} --strictPort`,
		cwd: "../app",
		url: `http://localhost:${PORT}`,
		reuseExistingServer: false,
	},
})
