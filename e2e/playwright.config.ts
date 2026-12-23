import { defineConfig, devices } from "@playwright/test"

const PORT = 5180

export default defineConfig({
	testDir: "./tests",
	reporter: "list",
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	use: {
		...devices["Desktop Chrome"],
		baseURL: `http://localhost:${PORT}`,
		// Set this to use a Chromium that is already installed.
		launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
	},
	webServer: {
		// The production build: what visitors load, without the dev server's slow first page.
		command: `npx vite build && npx vite preview --port ${PORT} --strictPort`,
		cwd: "../app",
		url: `http://localhost:${PORT}`,
		reuseExistingServer: false,
	},
})
