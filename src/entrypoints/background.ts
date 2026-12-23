import { defineBackground } from '#imports';
import { ANALYTICS_URL } from '@/app.config';
import { consentPageShown, deleteUsageData, installedOn, isConsentPageDue } from '@/utils/extension-analytics';
import { removeLegacyState } from '@/utils/storage';
import type { BackgroundMessage } from '@/utils/types';

/**
 * Opens the welcome page for new users. It also asks whether usage data may be sent, so an update
 * opens it once, at that question, for users who installed before the question existed.
 */
const openWelcomePage = async (reason: string) => {
	const asks = await isConsentPageDue();
	if (reason === 'install') {
		await installedOn.setValue(new Date().toISOString().slice(0, 10));
	} else if (reason !== 'update' || !asks) {
		return;
	}
	// Not where the page hides the question (Firefox before 140): an update can then ask later.
	if (asks) await consentPageShown.setValue(true);
	const hash = reason === 'install' ? '' : '#usage-data';
	await browser.tabs.create({ url: `${browser.runtime.getURL('/welcome.html')}${hash}` });
};

export default defineBackground(() => {
	browser.runtime.onInstalled.addListener((details) => {
		void removeLegacyState();
		void openWelcomePage(details.reason);
	});

	// Content scripts cannot use the action API, so they send their badge here. It is set for the
	// sending tab only: each tab shows the course it downloads, and the browser drops a tab's badge
	// when the tab navigates to another page.
	browser.runtime.onMessage.addListener((message: BackgroundMessage, sender, sendResponse) => {
		if (message.action === 'DELETE_USAGE_DATA') {
			deleteUsageData(ANALYTICS_URL).then(sendResponse, () => sendResponse(false));
			return true; // Keeps the channel open for the asynchronous sendResponse.
		}
		const tabId = sender.tab?.id;
		if (message.action !== 'SET_BADGE' || tabId === undefined) return;
		void browser.action.setBadgeText({ tabId, text: message.text });
		void browser.action.setBadgeBackgroundColor({ tabId, color: message.color });
	});
});
