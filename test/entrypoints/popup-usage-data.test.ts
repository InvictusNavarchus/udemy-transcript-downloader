// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { setUpUsageData } from '@/entrypoints/popup/usage-data';
import { allowUsageData, turnOffUsageData, usageDataAllowed } from '@/utils/extension-analytics';
import { trackEvent } from '@/utils/usage-events';

vi.mock('@/utils/usage-events', () => ({ trackEvent: vi.fn() }));

const setUp = async () => {
	const els = {
		section: document.createElement('section'),
		toggle: Object.assign(document.createElement('input'), { type: 'checkbox' }),
		remove: document.createElement('button'),
		status: document.createElement('p'),
	};
	document.body.replaceChildren(els.section, els.toggle, els.remove, els.status);
	await setUpUsageData(els, false);
	return els;
};

beforeEach(() => {
	fakeBrowser.reset();
	vi.mocked(trackEvent).mockClear();
});

describe('the "Send usage data" switch', () => {
	it('ignores a second click until the first one is saved', async () => {
		await allowUsageData();
		await turnOffUsageData();
		const { toggle } = await setUp();

		toggle.click();
		expect(toggle.disabled).toBe(true);
		toggle.click();
		await vi.waitFor(() => expect(toggle.disabled).toBe(false));

		expect(toggle.checked).toBe(true);
		expect(await usageDataAllowed.getValue()).toBe(true);
		expect(trackEvent).toHaveBeenCalledExactlyOnceWith('consent_given', {}, false);
	});
});

describe('the "Delete my data" button', () => {
	/** The background script turns usage data off first, unless it cannot be reached at all. */
	it.each([
		[true, true, 'Your usage data was deleted.'],
		[true, false, 'Could not delete your data. Sending is off; please try again later.'],
		[false, false, 'Could not delete your data. Sending is on; please try again later.'],
	])('says what happened (reached: %s, deleted: %s)', async (reached, deleted, text) => {
		await allowUsageData();
		const { remove, status, toggle } = await setUp();
		vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation(async () => {
			if (!reached) throw new Error('Could not establish connection.');
			await turnOffUsageData();
			return deleted;
		});

		remove.click();
		await vi.waitFor(() => expect(remove.disabled).toBe(false));
		expect(status.textContent).toBe(text);
		expect(toggle.checked).toBe(!reached);
	});
});
