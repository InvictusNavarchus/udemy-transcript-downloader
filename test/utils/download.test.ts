// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createDownloader } from '@/utils/download';
import { DownloadError } from '@/utils/errors';
import { generateZip } from '@/utils/file-generator';
import { courseState } from '@/utils/storage';
import type { ProcessingState, UdemyCurriculumItem } from '@/utils/types';
import { fetchCurriculum, fetchTranscript, getCourseId, type TranscriptResult } from '@/utils/udemy-api';
import type { Track } from '@/utils/usage-events';

// Only the network and the page are replaced; isVideoLecture, transcriptMarkdown and the
// title parsing stay real, as does storage (WXT's fake browser).
vi.mock('@/utils/udemy-api', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/utils/udemy-api')>()),
	getCourseId: vi.fn(),
	fetchCurriculum: vi.fn(),
	fetchTranscript: vi.fn(),
}));
vi.mock('@/utils/file-generator', () => ({ generateZip: vi.fn(async () => {}) }));

const COURSE_ID = 1;
const ENGLISH = { code: 'en', label: 'English', auto: false };

const lecture = (id: number): UdemyCurriculumItem => ({
	_class: 'lecture',
	id,
	title: `Lecture ${id}`,
	sort_order: id,
	type: 'lecture',
	asset: { id: id * 10, title: `video-${id}.mp4`, asset_type: 'Video' },
});
const chapter: UdemyCurriculumItem = { _class: 'chapter', id: 100, title: 'Chapter 1', sort_order: 0, type: 'chapter' };

const transcript = (markdown: string): TranscriptResult => ({ kind: 'transcript', markdown });

/** A promise resolved from the test, to hold the loop at a chosen await. */
const deferred = <T>() => {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

const track = vi.fn<Track>();
/** The usage data events reported so far, as [event, props]. */
const events = () => track.mock.calls.map(([event, props]) => [event, props] as [string, Record<string, unknown>]);

const saved = () => courseState(COURSE_ID).getValue();
/** Every state the loop saved for the course, in order. */
const savedStates = (setSpy: { mock: { calls: unknown[][] } }) =>
	setSpy.mock.calls
		.map(([items]) => (items as Record<string, ProcessingState>)[`course:${COURSE_ID}`])
		.filter((state) => state !== undefined);

beforeEach(() => {
	fakeBrowser.reset();
	document.title = 'Course: Test Course | Udemy';
	vi.mocked(getCourseId).mockReturnValue(COURSE_ID);
	vi.mocked(fetchCurriculum).mockResolvedValue([chapter, lecture(1), lecture(2)]);
	vi.mocked(fetchTranscript).mockImplementation(async (_courseId, lectureId) => transcript(`Text ${lectureId}`));
});

afterEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe('start', () => {
	it('downloads every video lecture, then zips them', async () => {
		const downloader = createDownloader(track);
		await downloader.start(ENGLISH);

		const state = await saved();
		expect(state?.status).toBe('completed');
		expect(state?.currentTask).toBe('Download Finished');
		expect(state?.courseTitle).toBe('Test Course');
		expect(state?.totalLectures).toBe(2); // The chapter is not counted
		expect(state?.completedLectures).toBe(2);
		expect(state?.curriculum.filter((item) => item.isCompleted).map((item) => item.markdownContent)).toEqual([
			'Text 1',
			'Text 2',
		]);
		expect(fetchTranscript).toHaveBeenCalledWith(COURSE_ID, 1, 'en');
		expect(generateZip).toHaveBeenCalledWith(state?.curriculum, 'Test Course');
		expect(downloader.runningCourseId()).toBeNull();
	});

	it('keeps a failed lecture incomplete, marks it in the ZIP, and goes on', async () => {
		vi.mocked(fetchTranscript).mockImplementation(async (_courseId, lectureId) => {
			if (lectureId === 1) throw new Error('HTTP 503');
			return transcript(`Text ${lectureId}`);
		});
		await createDownloader(track).start(ENGLISH);

		const state = await saved();
		const first = state?.curriculum.find((item) => item.id === 1);
		expect(first?.isCompleted).toBeFalsy();
		expect(first?.failedReason).toBe('HTTP 503');
		expect(first?.markdownContent).toBe('> [Transcript download failed: HTTP 503]');
		expect(state?.completedLectures).toBe(1);
		expect(state?.status).toBe('completed');
		expect(state?.currentTask).toContain('1 lecture(s) failed');
	});

	it('stops with an error when saving progress fails, keeping the fetched transcript', async () => {
		const realSet = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
		let failed = false;
		vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
			const state = (items as Record<string, ProcessingState>)[`course:${COURSE_ID}`];
			if (!failed && state?.completedLectures === 1) {
				failed = true;
				throw new Error('QUOTA_BYTES quota exceeded');
			}
			return realSet(items);
		});
		await createDownloader(track).start(ENGLISH);

		const state = await saved();
		expect(state?.status).toBe('error');
		expect(state?.currentTask).toBe('Error: QUOTA_BYTES quota exceeded');
		// Not replaced with a failure placeholder: the fetch succeeded, the save did not.
		expect(state?.curriculum.find((item) => item.id === 1)?.markdownContent).toBe('Text 1');
		expect(fetchTranscript).toHaveBeenCalledTimes(1);
		expect(generateZip).not.toHaveBeenCalled();
	});

	it('is ignored while a download runs in the tab', async () => {
		const fetch = deferred<TranscriptResult>();
		vi.mocked(fetchTranscript).mockReturnValueOnce(fetch.promise);
		const downloader = createDownloader(track);
		const first = downloader.start(ENGLISH);
		await vi.waitFor(() => expect(fetchTranscript).toHaveBeenCalled());

		await downloader.start(ENGLISH);
		expect(fetchCurriculum).toHaveBeenCalledTimes(1);

		fetch.resolve(transcript('Text 1'));
		await first;
		expect((await saved())?.status).toBe('completed');
	});

	it('does nothing outside the course player', async () => {
		vi.mocked(getCourseId).mockImplementation(() => {
			throw new Error('Course ID not found');
		});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const downloader = createDownloader(track);
		await downloader.start(ENGLISH);

		expect(fetchCurriculum).not.toHaveBeenCalled();
		expect(downloader.runningCourseId()).toBeNull();
	});
});

describe('pause and resume', () => {
	/** Starts a download and holds it in the fetch of lecture 1. */
	const startHeldInFirstLecture = async () => {
		const fetch = deferred<TranscriptResult>();
		vi.mocked(fetchTranscript).mockReturnValueOnce(fetch.promise);
		const downloader = createDownloader(track);
		const run = downloader.start(ENGLISH);
		await vi.waitFor(() => expect(fetchTranscript).toHaveBeenCalledTimes(1));
		return { downloader, run, fetch };
	};

	it('pauses after the current lecture, and Resume continues from saved progress', async () => {
		const { downloader, run, fetch } = await startHeldInFirstLecture();
		expect(downloader.runningCourseId()).toBe(COURSE_ID);

		downloader.pause(COURSE_ID);
		await vi.waitFor(async () => expect((await saved())?.status).toBe('pausing'));

		fetch.resolve(transcript('Text 1'));
		await run;
		let state = await saved();
		expect(state?.status).toBe('paused');
		expect(state?.completedLectures).toBe(1);
		expect(fetchTranscript).toHaveBeenCalledTimes(1);
		expect(downloader.runningCourseId()).toBeNull();

		await downloader.resume(COURSE_ID);
		state = await saved();
		expect(state?.status).toBe('completed');
		expect(state?.completedLectures).toBe(2);
		expect(fetchCurriculum).toHaveBeenCalledTimes(1); // Resumed, not started over
		expect(fetchTranscript).toHaveBeenCalledTimes(2); // Lecture 1 is not fetched again
	});

	it('carries on when Resume arrives before the current lecture finishes', async () => {
		const setSpy = vi.spyOn(fakeBrowser.storage.local, 'set');
		const { downloader, run, fetch } = await startHeldInFirstLecture();

		downloader.pause(COURSE_ID);
		await downloader.resume(COURSE_ID);
		fetch.resolve(transcript('Text 1'));
		await run;

		expect((await saved())?.status).toBe('completed');
		expect(savedStates(setSpy).map((state) => state.status)).not.toContain('paused');
	});

	it('carries on when Resume arrives while the pause is being saved', async () => {
		const realSet = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
		const pauseSave = deferred<void>();
		const pauseSaveStarted = deferred<void>();
		vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items) => {
			const state = (items as Record<string, ProcessingState>)[`course:${COURSE_ID}`];
			if (state?.status === 'paused') {
				pauseSaveStarted.resolve();
				await pauseSave.promise;
			}
			return realSet(items);
		});
		const { downloader, run, fetch } = await startHeldInFirstLecture();

		downloader.pause(COURSE_ID);
		fetch.resolve(transcript('Text 1'));
		await pauseSaveStarted.promise;
		const resume = downloader.resume(COURSE_ID);
		pauseSave.resolve();
		await Promise.all([run, resume]);

		// Not left 'paused' with no loop to resume it.
		const state = await saved();
		expect(state?.status).toBe('completed');
		expect(state?.completedLectures).toBe(2);
	});

	it('ignores Pause and Resume for another course', async () => {
		const { downloader, run, fetch } = await startHeldInFirstLecture();

		downloader.pause(2); // Not the downloading course: no effect
		downloader.pause(COURSE_ID);
		await downloader.resume(2); // Must not cancel the pause of course 1
		fetch.resolve(transcript('Text 1'));
		await run;

		expect((await saved())?.status).toBe('paused');
	});

	it('ignores Resume when the page has moved to another course', async () => {
		vi.mocked(getCourseId).mockReturnValue(2);
		await createDownloader(track).resume(COURSE_ID);

		expect(fetchCurriculum).not.toHaveBeenCalled();
		expect(await saved()).toBeNull();
	});
});

describe('errorKind', () => {
	beforeEach(() => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	it('is saved for failed lectures and removed when a retry succeeds', async () => {
		vi.mocked(fetchTranscript).mockRejectedValueOnce(new DownloadError('Lecture API Error: 429', 'http_429'));
		const downloader = createDownloader(track);
		await downloader.start(ENGLISH);
		expect((await saved())?.errorKind).toBe('http_429');
		await downloader.resume(COURSE_ID);
		expect((await saved())?.errorKind).toBeUndefined();
	});

	it('tells a ZIP that could not be built apart, and Resume builds it without fetching again', async () => {
		vi.mocked(generateZip).mockRejectedValueOnce(new Error('out of memory'));
		const downloader = createDownloader(track);
		await downloader.start(ENGLISH);
		expect(await saved()).toMatchObject({ status: 'error', errorKind: 'zip', currentTask: 'Error: out of memory' });
		expect(track).toHaveBeenLastCalledWith('download_finished', expect.objectContaining({ error_kind: 'zip' }));

		vi.mocked(fetchTranscript).mockClear();
		await downloader.resume(COURSE_ID);
		expect((await saved())?.status).toBe('completed');
		expect(fetchTranscript).not.toHaveBeenCalled();
	});

	it('is saved for a stopped download and removed by a new start', async () => {
		vi.mocked(fetchCurriculum).mockRejectedValueOnce(new DownloadError('changed', 'curriculum_shape'));
		const downloader = createDownloader(track);
		await downloader.start(ENGLISH);
		expect((await saved())?.errorKind).toBe('curriculum_shape');
		await downloader.start(ENGLISH);
		expect((await saved())?.errorKind).toBeUndefined();
	});
});

describe('usage data', () => {
	const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

	beforeEach(() => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	it('reports a start and a finish with the same random ID', async () => {
		await createDownloader(track).start(ENGLISH);
		const id = (await saved())?.downloadId;
		expect(id).toMatch(UUID_V4);
		expect(events()).toEqual([
			['download_started', { download_id: id, language: 'en', lectures: '1-50' }],
			[
				'download_finished',
				{
					download_id: id,
					language: 'en',
					result: 'ok',
					error_kind: undefined,
					failed_share: '0',
					no_transcript_share: '0',
					duration: '<1m',
				},
			],
		]);
	});

	it('contains nothing about the course', async () => {
		vi.mocked(getCourseId).mockReturnValue(987654);
		document.title = 'Course: Secret Course | Udemy';
		vi.mocked(fetchCurriculum).mockResolvedValue([chapter, { ...lecture(123456), title: 'Secret Lecture' }]);
		vi.mocked(fetchTranscript).mockRejectedValue(new Error('Failed for https://www.udemy.com/course/secret-course'));
		await createDownloader(track).start(ENGLISH);
		expect(events()).toHaveLength(2);
		expect(JSON.stringify(events())).not.toMatch(/secret|987654|123456|udemy/i);
	});

	it('does not call a download without any transcript a success', async () => {
		vi.mocked(fetchTranscript).mockResolvedValue({ kind: 'no-captions' });
		await createDownloader(track).start(ENGLISH);
		expect((await saved())?.status).toBe('completed');
		expect(events()[1]?.[1]).toMatchObject({ result: 'no_transcripts', no_transcript_share: '100', failed_share: '0' });
	});

	it('reports failed lectures by kind, and a retry under the same ID', async () => {
		vi.mocked(fetchTranscript).mockRejectedValueOnce(new DownloadError('Lecture API Error: 429', 'http_429'));
		const downloader = createDownloader(track);
		await downloader.start(ENGLISH);
		await downloader.resume(COURSE_ID);

		const id = (await saved())?.downloadId;
		expect(events().map(([event]) => event)).toEqual(['download_started', 'download_finished', 'download_finished']);
		expect(events()[1]?.[1]).toMatchObject({
			download_id: id,
			result: 'partial',
			error_kind: 'http_429',
			failed_share: '50-99',
		});
		expect(events()[2]?.[1]).toMatchObject({ download_id: id, result: 'ok', error_kind: undefined, failed_share: '0' });
	});

	it('uses a new ID for a new start', async () => {
		const downloader = createDownloader(track);
		await downloader.start(ENGLISH);
		await downloader.start(ENGLISH);
		const ids = events().map(([, props]) => props.download_id);
		expect(ids[0]).toBe(ids[1]);
		expect(ids[2]).toBe(ids[3]);
		expect(ids[0]).not.toBe(ids[2]);
	});

	it('reports nothing when paused', async () => {
		const downloader = createDownloader(track);
		vi.mocked(fetchTranscript).mockImplementationOnce(async () => {
			downloader.pause(COURSE_ID);
			return transcript('Text 1');
		});
		await downloader.start(ENGLISH);
		expect((await saved())?.status).toBe('paused');
		expect(events().map(([event]) => event)).toEqual(['download_started']);
	});

	it('reports a lecture list that could not be loaded', async () => {
		vi.mocked(fetchCurriculum).mockRejectedValue(new DownloadError('changed', 'curriculum_shape'));
		await createDownloader(track).start(ENGLISH);
		const ids = { download_id: expect.stringMatching(UUID_V4), language: 'en' };
		expect(events()).toEqual([
			['download_started', { ...ids, lectures: undefined }],
			['download_finished', { ...ids, result: 'error', error_kind: 'curriculum_shape', duration: '<1m' }],
		]);
	});

	it('reports a storage failure even though the error status cannot be saved', async () => {
		vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValue(new Error('QUOTA_BYTES quota exceeded'));
		await expect(createDownloader(track).start(ENGLISH)).rejects.toThrow('QUOTA_BYTES');
		expect(events().map(([, props]) => [props.result, props.error_kind])).toEqual([['error', 'storage']]);
	});

	it('gives a download saved without an ID one when it is resumed', async () => {
		const downloader = createDownloader(track);
		await downloader.start(ENGLISH);
		const { downloadId: _removed, ...old } = (await saved()) as ProcessingState;
		await courseState(COURSE_ID).setValue(old);
		track.mockClear();
		await downloader.resume(COURSE_ID);
		expect((await saved())?.downloadId).toMatch(UUID_V4);
		expect(events()[0]?.[1].download_id).toBe((await saved())?.downloadId);
	});
});
