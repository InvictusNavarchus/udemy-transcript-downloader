import { browser } from 'wxt/browser';
import {
	dataPermissions,
	installId,
	isUsageDataOn,
	turnOffUsageData,
	turnOnUsageDataAgain,
} from '@/utils/extension-analytics';
import type { BackgroundMessage } from '@/utils/types';
import { trackEvent } from '@/utils/usage-events';

interface UsageDataElements {
	section: HTMLElement;
	toggle: HTMLInputElement;
	remove: HTMLButtonElement;
	status: HTMLElement;
}

/**
 * Runs the "Send usage data" switch and the "Delete my data" button.
 * @param isPrivate - Whether the popup belongs to a private window
 */
export const setUpUsageData = async (els: UsageDataElements, isPrivate: boolean): Promise<void> => {
	const render = async () => {
		const [isOn, id, permissions] = await Promise.all([isUsageDataOn(), installId.getValue(), dataPermissions()]);
		els.toggle.checked = isOn;
		// Without an ID nothing was ever sent, or it has been deleted.
		els.remove.classList.toggle('hidden', id === null);
		els.section.classList.toggle('hidden', !permissions.supported);
	};

	/** One change at a time: a slow earlier click must not overwrite a later one. */
	const change = async (action: () => Promise<void>) => {
		els.toggle.disabled = els.remove.disabled = true;
		try {
			await action();
		} finally {
			await render();
			els.toggle.disabled = els.remove.disabled = false;
		}
	};

	const toggle = async () => {
		els.status.textContent = '';
		if (!els.toggle.checked) {
			await turnOffUsageData();
		} else if (await turnOnUsageDataAgain()) {
			trackEvent('consent_given', {}, isPrivate);
		} else {
			// Not allowed before, so the user has to read what is sent first.
			await browser.tabs.create({ url: `${browser.runtime.getURL('/welcome.html')}#usage-data` });
			window.close();
		}
	};

	const remove = async () => {
		els.status.textContent = 'Deleting…';
		// The background script does it, so that closing the popup does not interrupt it.
		const deleted: boolean = await browser.runtime
			.sendMessage({ action: 'DELETE_USAGE_DATA' } satisfies BackgroundMessage)
			.catch(() => false);
		if (deleted) {
			els.status.textContent = 'Your usage data was deleted.';
		} else {
			// Usually off, but still on if the background script could not be reached.
			const sending = (await isUsageDataOn()) ? 'on' : 'off';
			els.status.textContent = `Could not delete your data. Sending is ${sending}; please try again later.`;
		}
	};

	els.toggle.addEventListener('change', () => change(toggle));
	els.remove.addEventListener('click', () => change(remove));

	await render();
};
