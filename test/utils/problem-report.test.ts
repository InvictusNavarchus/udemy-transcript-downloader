import { describe, expect, it } from 'vitest';
import { downloadProblem, problemReportUrl } from '@/utils/problem-report';
import type { ProcessingState, UdemyCurriculumItem } from '@/utils/types';

const lecture: UdemyCurriculumItem = {
	_class: 'lecture',
	id: 1,
	title: 'Secret Lecture',
	sort_order: 1,
	type: 'lecture',
};
const state = (status: ProcessingState['status'], item: Partial<UdemyCurriculumItem> = {}): ProcessingState => ({
	status,
	courseId: 987654,
	courseTitle: 'Secret Course',
	language: 'en',
	languageLabel: 'English',
	totalLectures: 1,
	completedLectures: 0,
	currentTask: '',
	logs: [],
	curriculum: [{ ...lecture, ...item }],
	lastUpdated: 0,
});
const failed = { failedReason: 'Lecture API Error: 429' };

describe('downloadProblem', () => {
	it('finds a stopped download and failed lectures', () => {
		expect(downloadProblem(state('error'))).toBe('download_stopped');
		expect(downloadProblem(state('completed', failed))).toBe('lectures_failed');
	});

	it('finds nothing when all went well, nothing was started, or a retry is running', () => {
		expect(downloadProblem(null)).toBeNull();
		expect(downloadProblem(state('completed', { isCompleted: true }))).toBeNull();
		expect(downloadProblem(state('running', failed))).toBeNull();
	});
});

describe('problemReportUrl', () => {
	const report = (...args: Parameters<typeof problemReportUrl>) => new URL(problemReportUrl(...args));

	it('opens a new issue with the technical details', () => {
		const url = report('lectures_failed', 'http_429', '0.3.0', 'Mozilla/5.0 (X11; Linux) A&B #1');
		expect(url.origin + url.pathname).toBe(
			'https://github.com/InvictusNavarchus/udemy-transcript-downloader/issues/new',
		);
		expect([...url.searchParams.keys()]).toEqual(['title', 'body']);
		expect(url.searchParams.get('title')).toBe('Some lectures failed to download');
		const body = url.searchParams.get('body');
		expect(body).toContain('- Error: http_429\n');
		expect(body).toContain('- Extension version: 0.3.0\n');
		expect(body).toContain('- Browser: Mozilla/5.0 (X11; Linux) A&B #1\n');
	});

	it('says so when the kind is not known', () => {
		expect(report('download_stopped', undefined, '0.3.0', 'UA').searchParams.get('body')).toContain(
			'- Error: unknown\n',
		);
	});
});
