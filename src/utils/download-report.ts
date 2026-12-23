import type { ErrorKind } from './errors';
import { failedLectures } from './status';
import type { UdemyCurriculumItem } from './types';
import { isVideoLecture } from './udemy-api';

/** How a download ended. `ok` means every lecture has a transcript, `partial` that some do. */
export type DownloadResult = 'ok' | 'partial' | 'no_transcripts' | 'error';
export type LectureShare = '0' | '1-49' | '50-99' | '100';
export type LectureCount = '1-50' | '51-200' | '201+';
export type Duration = '<1m' | '1-5m' | '5-15m' | '15m+';

/** Ranges instead of exact numbers, which could help to recognise a course. */
export const lectureCount = (lectures: number): LectureCount | undefined => {
	if (lectures === 0) return undefined;
	if (lectures <= 50) return '1-50';
	return lectures <= 200 ? '51-200' : '201+';
};

export const durationRange = (ms: number): Duration => {
	const minutes = ms / 60_000;
	if (minutes < 1) return '<1m';
	if (minutes < 5) return '1-5m';
	return minutes < 15 ? '5-15m' : '15m+';
};

/** Percentage range. Only none is '0' and only all is '100', however close the rest comes. */
export const lectureShare = (part: number, total: number): LectureShare => {
	if (part === 0) return '0';
	if (part === total) return '100';
	return part / total < 0.5 ? '1-49' : '50-99';
};

const mostCommon = (kinds: ErrorKind[]): ErrorKind | undefined => {
	const count = (kind: ErrorKind) => kinds.filter((k) => k === kind).length;
	return [...new Set(kinds)].sort((a, b) => count(b) - count(a))[0];
};

/** The notes older versions saved for lectures without a transcript, before `noTranscript` existed. */
const NO_TRANSCRIPT_NOTE = /^> \[No .+\]$/;

const lacksTranscript = (item: UdemyCurriculumItem): boolean =>
	item.noTranscript ?? NO_TRANSCRIPT_NOTE.test(item.markdownContent ?? '');

/**
 * The outcome of a download that went through all lectures. Taken from the lectures themselves:
 * the saved status is 'completed' even if every lecture failed or had no transcript.
 * @param errors - The kind of each lecture failure in this run
 */
export const finishedOutcome = (curriculum: UdemyCurriculumItem[], errors: ErrorKind[]) => {
	const lectures = curriculum.filter(isVideoLecture);
	const failed = failedLectures(lectures).length;
	const without = lectures.filter(lacksTranscript).length;
	const transcripts = lectures.length - failed - without;
	const result: DownloadResult =
		transcripts <= 0 ? 'no_transcripts' : transcripts === lectures.length ? 'ok' : 'partial';
	return {
		result,
		error_kind: mostCommon(errors),
		failed_share: lectureShare(failed, lectures.length),
		no_transcript_share: lectureShare(without, lectures.length),
	};
};
