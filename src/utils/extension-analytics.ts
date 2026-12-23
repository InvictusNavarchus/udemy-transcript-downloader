/**
 * Opt-in usage data, sent to https://extension-analytics.navarchus.dev.
 *
 * Nothing here is specific to this extension: the app name and URL come from app.config.ts, and
 * the events are in usage-events.ts. The rules and the API are in the extension-analytics
 * repository's design.md.
 */
import { defineAnalyticsProvider } from '@wxt-dev/analytics';
import type { AnalyticsConfig, AnalyticsTrackEvent } from '@wxt-dev/analytics/types';
import { browser } from 'wxt/browser';
import { storage } from '#imports';

/** The user's answer to "Allow usage data?"; null until they answer. */
export const usageDataAllowed = storage.defineItem<boolean>('local:usage_data:allowed');

/** Random ID of this installation. Created when the user allows usage data, never before. */
export const installId = storage.defineItem<string>('local:usage_data:install_id');

/** Date of the first install (YYYY-MM-DD), kept on the device until usage data is allowed. */
export const installedOn = storage.defineItem<string>('local:usage_data:installed_on');

/** Whether the page with the question has been opened, so that an update opens it at most once. */
export const consentPageShown = storage.defineItem<boolean>('local:usage_data:page_shown', { fallback: false });

// --- Firefox's own data permissions ---

/** What Firefox asks the user about; both are declared as optional in wxt.config.ts. */
const FIREFOX_DATA_PERMISSIONS = ['technicalAndInteraction', 'locationInfo'];

/** The browser types follow Chrome, which has no data_collection permissions. */
interface FirefoxPermissions {
	getAll(): Promise<{ data_collection?: string[] }>;
	request(permissions: { data_collection: string[] }): Promise<boolean>;
}
const firefoxPermissions = () => browser.permissions as unknown as FirefoxPermissions;

interface DataPermissions {
	/** false on Firefox before 140, which cannot ask for these permissions: usage data stays off. */
	supported: boolean;
	usage: boolean;
	country: boolean;
}

/** What the browser itself allows. The user can change Firefox's permissions in about:addons anytime. */
export const dataPermissions = async (): Promise<DataPermissions> => {
	if (import.meta.env.BROWSER !== 'firefox') return { supported: true, usage: true, country: true };
	const granted = (await firefoxPermissions().getAll()).data_collection;
	return {
		supported: granted !== undefined,
		usage: granted?.includes('technicalAndInteraction') ?? false,
		country: granted?.includes('locationInfo') ?? false,
	};
};

// --- The user's choice ---

/** Whether events are sent right now: the user allowed it, and so does the browser. */
export const isUsageDataOn = async (): Promise<boolean> => {
	const [allowed, permissions] = await Promise.all([usageDataAllowed.getValue(), dataPermissions()]);
	return allowed === true && permissions.usage;
};

/**
 * Turns usage data on, creating the install ID if there is none.
 * Call it directly from a click, before any await: Firefox only shows its permission prompt then.
 * @returns false if the user refused Firefox's prompt, which counts as "No thanks"
 */
export const allowUsageData = async (): Promise<boolean> => {
	if (
		import.meta.env.BROWSER === 'firefox' &&
		!(await firefoxPermissions().request({ data_collection: FIREFOX_DATA_PERMISSIONS }))
	) {
		await usageDataAllowed.setValue(false);
		return false;
	}
	if (!(await installId.getValue())) await installId.setValue(crypto.randomUUID());
	await usageDataAllowed.setValue(true);
	return true;
};

/**
 * Turns usage data back on for a user who allowed it before, without asking again.
 * @returns false if the question has to be asked: they never allowed it, deleted their data since,
 *   or took back Firefox's permission
 */
export const turnOnUsageDataAgain = async (): Promise<boolean> => {
	const [id, permissions] = await Promise.all([installId.getValue(), dataPermissions()]);
	if (!id || !permissions.usage) return false;
	await usageDataAllowed.setValue(true);
	return true;
};

/**
 * Whether an update should open the page with the question: only for users who never saw it, and
 * only where the answer can be yes.
 */
export const isConsentPageDue = async (): Promise<boolean> => {
	const [shown, answer, { supported }] = await Promise.all([
		consentPageShown.getValue(),
		usageDataAllowed.getValue(),
		dataPermissions(),
	]);
	return !shown && answer === null && supported;
};

/** Stops sending. The install ID stays, so that the data already sent can still be deleted. */
export const turnOffUsageData = (): Promise<void> => usageDataAllowed.setValue(false);

// --- Sending ---

/** A slow server must not keep the background script alive or block a deletion. */
const REQUEST_TIMEOUT_MS = 10_000;

/** Requests must carry nothing beyond their body and the headers the browser insists on. */
const requestOptions = (): RequestInit => ({
	credentials: 'omit',
	referrerPolicy: 'no-referrer',
	cache: 'no-store',
	signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
});

/** Events being sent, so that a deletion can wait for them instead of being undone by them. */
const inFlight = new Set<Promise<void>>();

/** The deletion in progress, if any. No event may be sent during it. */
let deletion: Promise<boolean> | null = null;

const installType = async (): Promise<string> => {
	try {
		return (await browser.management.getSelf()).installType;
	} catch {
		return 'other';
	}
};

/**
 * Sends one event. The body is built field by field from what design.md lists: WXT's module also
 * attaches the page's URL and title to every event, and those must never be sent.
 */
const sendEvent = async (app: string, url: string, { event, user }: AnalyticsTrackEvent): Promise<void> => {
	const [type, installed, permissions] = await Promise.all([installType(), installedOn.getValue(), dataPermissions()]);
	// Read last, right before sending. The ID is ours and not `user.id`: the module reads that once
	// when the background starts, which can be before the user allowed usage data.
	const [allowed, id] = await Promise.all([usageDataAllowed.getValue(), installId.getValue()]);
	if (!allowed || !id || !permissions.usage || deletion) return;

	const { browser: browserName, browserVersion, os } = user.properties;
	const majorVersion = Number.parseInt(browserVersion ?? '', 10);
	await fetch(`${url}/v1/events`, {
		...requestOptions(),
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			app,
			app_version: browser.runtime.getManifest().version,
			install_id: id,
			installed_on: installed ?? undefined,
			install_type: type,
			browser: browserName ?? 'other',
			browser_version: majorVersion > 0 ? majorVersion : undefined,
			os: os ?? 'other',
			ui_language: browser.i18n.getUILanguage(),
			share_country: permissions.country,
			event: event.name,
			props: event.properties ?? {},
		}),
	});
};

interface ProviderOptions {
	/** The app name the Worker knows. */
	app: string;
	/** null in builds that must not send anything. */
	url: string | null;
}

const extensionAnalytics = defineAnalyticsProvider<ProviderOptions>((_analytics, _config, { app, url }) => ({
	// Lost events are acceptable, so there is no retry; the module ignores a rejection.
	track: async (event) => {
		if (url === null) return;
		const sending = sendEvent(app, url, event);
		inFlight.add(sending);
		try {
			await sending;
		} finally {
			inFlight.delete(sending);
		}
	},
	page: async () => {},
	identify: async () => {},
}));

/** The configuration of WXT's analytics module, for app.config.ts. */
export const analyticsConfig = (options: ProviderOptions): AnalyticsConfig => ({
	enabled: { getValue: async () => (await usageDataAllowed.getValue()) === true },
	// The module creates and saves an ID as soon as the background starts, before the user is asked,
	// unless there is one already. An empty one stops that; sendEvent uses the real one.
	userId: { getValue: () => '' },
	providers: [extensionAnalytics(options)],
});

const deleteInstall = async (url: string | null): Promise<boolean> => {
	await turnOffUsageData();
	await Promise.allSettled(inFlight);
	const id = await installId.getValue();
	if (id && url !== null) {
		try {
			const response = await fetch(`${url}/v1/installs/${id}`, { ...requestOptions(), method: 'DELETE' });
			if (response.status !== 204) return false;
		} catch {
			return false;
		}
	}
	// Again, because a page could have turned it on during the request. Without an ID, it would look
	// on while nothing is sent.
	await turnOffUsageData();
	await installId.removeValue();
	return true;
};

/**
 * "Delete my data": turns usage data off, deletes everything sent from this installation, and
 * forgets its ID. Must run in the background, where the events are sent from.
 * @returns false if the server did not confirm. The ID is then kept, because without it nobody
 *   could ask for the deletion again.
 */
export const deleteUsageData = (url: string | null): Promise<boolean> => {
	deletion ??= deleteInstall(url).finally(() => {
		deletion = null;
	});
	return deletion;
};
