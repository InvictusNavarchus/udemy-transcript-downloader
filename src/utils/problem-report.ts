import type { ErrorKind } from './errors';
import { failedLectures } from './status';
import type { ProcessingState } from './types';

/** The problems the popup offers to report, with the title of the report. */
const TITLES = {
	course_unreadable: 'The popup could not read the course page',
	download_stopped: 'A download stopped with an error',
	lectures_failed: 'Some lectures failed to download',
	save_zip_failed: 'Save ZIP failed',
};
export type Problem = keyof typeof TITLES;

/** What went wrong with a course's download, if anything. */
export const downloadProblem = (state: ProcessingState | null): Problem | null => {
	if (state?.status === 'error') return 'download_stopped';
	if (state?.status === 'completed' && failedLectures(state.curriculum).length > 0) return 'lectures_failed';
	return null;
};

/**
 * Address of a new GitHub issue with the technical details filled in, for the user to complete.
 * Issues are public, so this takes the error's kind and never its message, which can contain a
 * course's address. Only title and body are filled in: GitHub answers 404 if a visitor may not use
 * a parameter, such as labels.
 * @param kind - Missing for downloads that failed in a version that did not save it
 */
export const problemReportUrl = (
	problem: Problem,
	kind: ErrorKind | undefined,
	version: string,
	userAgent: string,
): string => {
	const body = `**What happened?**

<!-- Describe what you did and what you saw. This report is public: leave out course names and links if you don't want to share them. -->


**Details filled in by the extension**

- Error: ${kind ?? 'unknown'}
- Extension version: ${version}
- Browser: ${userAgent}
`;
	const query = new URLSearchParams({ title: TITLES[problem], body });
	return `https://github.com/InvictusNavarchus/udemy-transcript-downloader/issues/new?${query}`;
};
