import { createAnalytics } from '@wxt-dev/analytics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
	allowUsageData,
	analyticsConfig,
	consentPageShown,
	deleteUsageData,
	installedOn,
	installId,
	isConsentPageDue,
	isUsageDataOn,
	turnOffUsageData,
	turnOnUsageDataAgain,
	usageDataAllowed,
} from '@/utils/extension-analytics';

// The module only sends events from the background.
vi.mock('@wxt-dev/is-background', () => ({ isBackground: () => true }));

const URL_BASE = 'https://analytics.example';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
const analytics = (url: string | null = URL_BASE) => createAnalytics(analyticsConfig({ app: 'udemy-transcript', url }));
const sentBodies = () =>
	fetchMock.mock.calls.filter(([, init]) => init.method === 'POST').map(([, init]) => JSON.parse(String(init.body)));

/** What Firefox's permissions API reports and answers. `granted: undefined` is Firefox before 140. */
const onFirefox = (granted: string[] | undefined, accepts = true) => {
	vi.stubEnv('BROWSER', 'firefox');
	const request = vi.fn(async () => accepts);
	const getAll = vi.fn(async () => ({ permissions: [], ...(granted && { data_collection: granted }) }));
	Object.assign(fakeBrowser, { permissions: { getAll, request } });
	return { request };
};

beforeEach(() => {
	fakeBrowser.reset();
	fetchMock.mockReset().mockImplementation(async () => new Response(null, { status: 204 }));
	vi.stubGlobal('fetch', fetchMock);
	// Service workers have a location, which the module reads for every event.
	vi.stubGlobal('location', { href: 'https://www.udemy.com/course/secret-course/learn/lecture/1' });
	vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ manifest_version: 3, name: 'x', version: '1.2.3' });
	Object.assign(fakeBrowser.runtime, {
		getPlatformInfo: async () => ({ os: 'linux', arch: 'x86-64' }),
		onConnect: { addListener: () => {} },
	});
	Object.assign(fakeBrowser, {
		management: { getSelf: async () => ({ installType: 'development' }) },
		i18n: { getUILanguage: () => 'en-US' },
	});
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('without consent', () => {
	it('creates no ID and sends nothing before the user answers', async () => {
		await analytics().track('popup_opened', { page_state: 'ready' });
		expect(fetchMock).not.toHaveBeenCalled();
		// Nothing at all is stored: the module would otherwise save an ID of its own.
		expect(await fakeBrowser.storage.local.get()).toEqual({});
	});

	it('sends nothing after the user turned it off', async () => {
		await allowUsageData();
		await turnOffUsageData();
		await analytics().track('popup_opened');
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('with consent', () => {
	it('sends exactly the agreed fields', async () => {
		await installedOn.setValue('2026-12-22');
		await allowUsageData();
		await analytics().track('popup_opened', { page_state: 'ready' });

		expect(fetchMock.mock.calls[0]?.[0]).toBe(`${URL_BASE}/v1/events`);
		const [body] = sentBodies();
		expect(body).toEqual({
			app: 'udemy-transcript',
			app_version: '1.2.3',
			install_id: await installId.getValue(),
			installed_on: '2026-12-22',
			install_type: 'development',
			browser: expect.any(String),
			os: 'linux',
			ui_language: 'en-US',
			share_country: true,
			event: 'popup_opened',
			props: { page_state: 'ready' },
		});
		expect(body.install_id).toMatch(UUID_V4);
		expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('secret-course');
	});

	it('uses an ID created after the background started', async () => {
		const client = analytics();
		await client.track('popup_opened');
		await allowUsageData();
		await client.track('consent_given');
		expect(sentBodies().map((b) => [b.event, b.install_id])).toEqual([['consent_given', await installId.getValue()]]);
	});

	it('keeps the ID when turned off and on again', async () => {
		await allowUsageData();
		const id = await installId.getValue();
		await turnOffUsageData();
		await allowUsageData();
		expect(await installId.getValue()).toBe(id);
	});

	it('ignores a server that fails or cannot be reached', async () => {
		await allowUsageData();
		fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await expect(analytics().track('popup_opened')).resolves.toBeUndefined();
	});

	it('sends nothing from a build without a URL', async () => {
		await allowUsageData();
		await analytics(null).track('popup_opened');
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('on Firefox', () => {
	const BOTH = ['technicalAndInteraction', 'locationInfo'];

	it('asks for both data permissions before allowing', async () => {
		const { request } = onFirefox(BOTH);
		expect(await allowUsageData()).toBe(true);
		expect(request).toHaveBeenCalledWith({ data_collection: BOTH });
	});

	it('calls the prompt before anything asynchronous, or Firefox refuses it', async () => {
		const { request } = onFirefox(BOTH);
		const allowing = allowUsageData();
		expect(request).toHaveBeenCalled();
		await allowing; // Its storage writes must not reach the next test.
	});

	it('stays off, without an ID, when the prompt is refused', async () => {
		onFirefox([], false);
		expect(await allowUsageData()).toBe(false);
		expect(await usageDataAllowed.getValue()).toBe(false);
		expect(await installId.getValue()).toBeNull();
	});

	it('leaves out the country without locationInfo', async () => {
		onFirefox(['technicalAndInteraction']);
		await allowUsageData();
		await analytics().track('popup_opened');
		expect(sentBodies()[0].share_country).toBe(false);
	});

	it.each([
		['the usage permission was removed', ['locationInfo']],
		['Firefox is older than 140', undefined],
	])('sends nothing when %s', async (_case, granted) => {
		onFirefox(granted);
		await allowUsageData();
		await analytics().track('popup_opened');
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('isUsageDataOn', () => {
	it('follows the user', async () => {
		expect(await isUsageDataOn()).toBe(false);
		await allowUsageData();
		expect(await isUsageDataOn()).toBe(true);
		await turnOffUsageData();
		expect(await isUsageDataOn()).toBe(false);
	});

	it('is false when the Firefox permission was taken back after allowing', async () => {
		onFirefox([]);
		await allowUsageData();
		expect(await usageDataAllowed.getValue()).toBe(true);
		expect(await isUsageDataOn()).toBe(false);
	});
});

describe('turnOnUsageDataAgain', () => {
	it('works for a user who allowed it before', async () => {
		await allowUsageData();
		await turnOffUsageData();
		expect(await turnOnUsageDataAgain()).toBe(true);
		expect(await usageDataAllowed.getValue()).toBe(true);
	});

	it('refuses, so that the question is asked, when it was never allowed', async () => {
		expect(await turnOnUsageDataAgain()).toBe(false);
		expect(await usageDataAllowed.getValue()).toBeNull();
	});

	it('refuses after the data was deleted', async () => {
		await allowUsageData();
		await deleteUsageData(URL_BASE);
		expect(await turnOnUsageDataAgain()).toBe(false);
	});

	it('refuses when the Firefox permission was taken back', async () => {
		onFirefox([]);
		await allowUsageData();
		await turnOffUsageData();
		expect(await turnOnUsageDataAgain()).toBe(false);
	});
});

describe('isConsentPageDue', () => {
	it('is true for a user who never saw the question', async () => {
		expect(await isConsentPageDue()).toBe(true);
	});

	it('is false once the page was opened, even without an answer', async () => {
		await consentPageShown.setValue(true);
		expect(await isConsentPageDue()).toBe(false);
	});

	it.each([true, false])('is false after the user answered (%s)', async (answer) => {
		await usageDataAllowed.setValue(answer);
		expect(await isConsentPageDue()).toBe(false);
	});

	it('is false on Firefox before 140, where usage data cannot be allowed', async () => {
		onFirefox(undefined);
		expect(await isConsentPageDue()).toBe(false);
	});
});

describe('deleteUsageData', () => {
	it('turns usage data off, deletes, and forgets the ID', async () => {
		await allowUsageData();
		const id = await installId.getValue();
		expect(await deleteUsageData(URL_BASE)).toBe(true);
		expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
			`${URL_BASE}/v1/installs/${id}`,
			expect.objectContaining({ method: 'DELETE' }),
		);
		expect(await usageDataAllowed.getValue()).toBe(false);
		expect(await installId.getValue()).toBeNull();

		await allowUsageData();
		expect(await installId.getValue()).not.toBe(id);
	});

	it('also works while usage data is off', async () => {
		await allowUsageData();
		await turnOffUsageData();
		expect(await deleteUsageData(URL_BASE)).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it.each<[string, () => Promise<Response>]>([
		['the server answers 503', async () => new Response(null, { status: 503 })],
		['the server answers 200', async () => new Response('ok')],
		[
			'the request fails',
			async () => {
				throw new TypeError('Failed to fetch');
			},
		],
	])('keeps the ID, but stays off, when %s', async (_case, answer) => {
		await allowUsageData();
		const id = await installId.getValue();
		fetchMock.mockImplementation(answer);
		expect(await deleteUsageData(URL_BASE)).toBe(false);
		expect(await installId.getValue()).toBe(id);
		expect(await usageDataAllowed.getValue()).toBe(false);
	});

	it('waits for events being sent, which would otherwise arrive after the deletion', async () => {
		await allowUsageData();
		let finishPost!: () => void;
		fetchMock.mockImplementationOnce(
			() => new Promise((resolve) => (finishPost = () => resolve(new Response(null, { status: 204 })))),
		);
		const tracking = analytics().track('popup_opened');
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

		const deleting = deleteUsageData(URL_BASE);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(fetchMock).toHaveBeenCalledTimes(1);

		finishPost();
		await Promise.all([tracking, deleting]);
		expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'DELETE']);
	});

	it('wins over turning usage data on while it runs', async () => {
		await allowUsageData();
		let finishDelete!: () => void;
		fetchMock.mockImplementationOnce(
			() => new Promise((resolve) => (finishDelete = () => resolve(new Response(null, { status: 204 })))),
		);
		const deleting = deleteUsageData(URL_BASE);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

		expect(await turnOnUsageDataAgain()).toBe(true);
		await analytics().track('consent_given');
		finishDelete();

		expect(await deleting).toBe(true);
		expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['DELETE']);
		expect(await isUsageDataOn()).toBe(false);
		expect(await installId.getValue()).toBeNull();
	});

	it('sends events again after a failed deletion, once turned back on', async () => {
		await allowUsageData();
		fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
		await deleteUsageData(URL_BASE);
		await turnOnUsageDataAgain();
		await analytics().track('consent_given');
		expect(sentBodies()).toHaveLength(1);
	});
});
