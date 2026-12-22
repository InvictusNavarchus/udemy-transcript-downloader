import { browser } from 'wxt/browser';
import {
	dataPermissions,
	installId,
	turnOffUsageData,
	turnOnUsageDataAgain,
	usageDataAllowed,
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
		const [allowed, id, permissions] = await Promise.all([
			usageDataAllowed.getValue(),
			installId.getValue(),
			dataPermissions(),
		]);
		// In Firefox the user can also take the permission back in about:addons.
		els.toggle.checked = allowed === true && permissions.usage;
		// Without an ID nothing was ever sent, or it has been deleted.
		els.remove.classList.toggle('hidden', id === null);
		els.section.classList.toggle('hidden', !permissions.supported);
	};

	els.toggle.addEventListener('change', async () => {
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
		await render();
	});

	els.remove.addEventListener('click', async () => {
		els.toggle.disabled = els.remove.disabled = true;
		els.status.textContent = 'Deleting…';
		// The background script does it, so that closing the popup does not interrupt it.
		const deleted: boolean = await browser.runtime
			.sendMessage({ action: 'DELETE_USAGE_DATA' } satisfies BackgroundMessage)
			.catch(() => false);
		els.status.textContent = deleted
			? 'Your usage data was deleted.'
			: 'Could not delete your data. Sending is off; please try again later.';
		await render();
		els.toggle.disabled = els.remove.disabled = false;
	});

	await render();
};
