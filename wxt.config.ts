import { defineConfig, type UserManifest } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
	srcDir: 'src',
	modules: ['@wxt-dev/auto-icons', '@wxt-dev/analytics/module'],
	manifest: ({ browser, mode }) => {
		// Test builds can be installed next to the real extension, so they need their own name and ID.
		const isTest = mode === 'test';
		const manifest: UserManifest = {
			...(isTest && { name: 'Udemy Transcript Downloader (Test)' }),
			permissions: ['storage', 'unlimitedStorage', 'activeTab'],
			host_permissions: ['https://www.udemy.com/*'],
			action: {
				default_popup: 'entrypoints/popup/index.html',
			},
		};

		if (browser === 'firefox') {
			manifest.browser_specific_settings = {
				gecko: {
					id: `udemy-transcript-downloader${isTest ? '-test' : ''}@InvictusNavarchus`,
					data_collection_permissions: {
						required: ['none'],
						// Usage data and the country it includes, both only after the user clicks Allow.
						optional: ['technicalAndInteraction', 'locationInfo'],
					},
				},
			};
		}

		return manifest;
	},
});
