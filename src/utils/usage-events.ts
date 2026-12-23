import { analytics } from '#analytics';
import type { DownloadResult, Duration, LectureCount, LectureShare } from './download-report';
import type { ErrorKind } from './errors';

/**
 * What the popup found in the active tab. Never which page or course it was. `course_id_missing` is
 * a course player page without a readable course ID, probably because Udemy changed the page.
 */
export type PageState = 'ready' | 'not_course_player' | 'needs_reload' | 'course_id_missing';
export type Feature = 'pause' | 'resume' | 'retry_failed' | 'save_zip' | 'delete_course' | 'help';

/**
 * Every event this extension can send, with its props. Defined in extension-analytics' design.md;
 * the Worker rejects anything else. Props are fixed values or ranges, never free text.
 */
export interface UsageEvents {
	consent_given: Record<string, never>;
	popup_opened: { page_state: PageState };
	languages_failed: { error_kind: ErrorKind };
	download_started: { download_id: string; language: string; lectures?: LectureCount };
	download_finished: {
		download_id: string;
		language: string;
		result: DownloadResult;
		error_kind?: ErrorKind;
		failed_share?: LectureShare;
		no_transcript_share?: LectureShare;
		duration: Duration;
	};
	feature_used: { feature: Feature };
}

/** Reports an event from a place that already knows whether it is in a private window. */
export type Track = <E extends keyof UsageEvents>(event: E, props: UsageEvents[E]) => void;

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
