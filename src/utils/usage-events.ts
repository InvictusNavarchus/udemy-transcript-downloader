import { analytics } from '#analytics';

/** Every event this extension can send, with its props. Defined in extension-analytics' design.md. */
export interface UsageEvents {
	consent_given: Record<string, never>;
}

/**
 * Reports an event. Never throws and never waits: whatever happens here must not affect the
 * extension. Without the user's permission, the background script drops the event.
 * @param isPrivate - Whether this happened in a private window, from which nothing may be sent
 */
export const trackEvent = <E extends keyof UsageEvents>(event: E, props: UsageEvents[E], isPrivate: boolean): void => {
	if (isPrivate) return;
	try {
		analytics.track(event, { ...props }).catch(() => {});
	} catch {
		// Connecting to the background script fails at once if the extension was updated or removed
		// while this page stayed open.
	}
};
