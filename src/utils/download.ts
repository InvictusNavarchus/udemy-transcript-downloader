import { durationRange, finishedOutcome, lectureCount } from '@/utils/download-report';
import { type ErrorKind, errorKind, withKind } from '@/utils/errors';
import { generateZip } from '@/utils/file-generator';
import { badgeFor, failedLectures } from '@/utils/status';
import { courseState } from '@/utils/storage';
import type { BackgroundMessage, CaptionLanguage, ProcessingState, UdemyCurriculumItem } from '@/utils/types';
import {
	courseTitleFromDocumentTitle,
	fetchCurriculum,
	fetchTranscript,
	getCourseId,
	isVideoLecture,
	type TranscriptResult,
	transcriptMarkdown,
} from '@/utils/udemy-api';
import type { Track } from '@/utils/usage-events';

type Updater = (patch: Partial<ProcessingState>) => Promise<void>;
/**
 * The download loop running in this tab. Only one may run, and only it writes its course's
 * state while it runs. Pause is an in-memory signal the loop reads at each lecture, not a
 * storage write: a storage write from outside raced with the loop's own progress saves, and
 * whichever landed last won (a Pause could be overwritten back to 'running', or a Resume lost).
 */
interface ActiveDownload {
	/** The course being downloaded; Pause and Resume name their course so they only act on it. */
	courseId: number;
	pauseRequested: boolean;
	/**
	 * The loop's state writer, so Pause and Resume can show their effect at once. They write
	 * through the loop's own in-memory state, which keeps it the single source of truth. Null
	 * until the saved state is loaded: the loop already counts as running then, so that a
	 * second Start is ignored, but there is no state to write through yet.
	 */
	update: Updater | null;
}

/** Start fetches the course again in `language`; Resume continues with the saved language. */
type Run = { mode: 'start'; language: CaptionLanguage } | { mode: 'resume'; courseId: number };

/**
 * The download loop of one tab: fetches the course's transcripts lecture by lecture, saving
 * progress after each so the download survives a pause or a closed tab, then zips them.
 * A factory rather than module state, so each content script (and each test) has its own.
 * @param track - Reports usage data. Must neither throw nor wait
 */
export const createDownloader = (track: Track) => {
	// One object rather than separate flags, so "is a loop running" and its details cannot disagree.
	let active: ActiveDownload | null = null;

	const processDownload = async (run: Run) => {
		if (active) {
			// Resume while the loop is still finishing the lecture it was on when Pause arrived:
			// cancelling the signal lets that loop carry on. Only a Resume for that loop's course
			// counts: the tab may since have moved to another course page, and a Resume meant for
			// that course must not cancel the pause of the one downloading. Start is ignored while
			// a loop runs (one loop per tab; the popup says so).
			if (run.mode === 'resume' && run.courseId === active.courseId && active.pauseRequested) {
				active.pauseRequested = false;
				await active.update?.({ status: 'running', currentTask: 'Resuming...' });
			}
			return;
		}
		// The course is the one open in this tab. Udemy switches pages without reloading, so read
		// it now rather than when the script was injected.
		let courseId: number;
		try {
			courseId = getCourseId();
		} catch (e) {
			// No course to record the error against; the popup only offers Start on a player page.
			console.error(e);
			if (run.mode === 'start') {
				const ids = { download_id: crypto.randomUUID(), language: run.language.code };
				track('download_started', ids);
				track('download_finished', { ...ids, result: 'error', error_kind: errorKind(e), duration: '<1m' });
			}
			return;
		}
		// The popup sent Resume for the course it saw on this page; if the page has moved to
		// another course since, resuming would act on the wrong one.
		if (run.mode === 'resume' && run.courseId !== courseId) return;

		const download: ActiveDownload = { courseId, pauseRequested: false, update: null };
		active = download;
		try {
			await runDownload(run, download);
		} finally {
			active = null;
		}
	};

	const runDownload = async (run: Run, download: ActiveDownload) => {
		const { courseId } = download;
		const startedAt = Date.now();
		const store = courseState(courseId);
		const saved = await store.getValue();
		const courseTitle = courseTitleFromDocumentTitle(document.title);

		let state: ProcessingState = saved ?? {
			status: 'running',
			courseId,
			courseTitle,
			language: 'en',
			languageLabel: 'English',
			totalLectures: 0,
			completedLectures: 0,
			currentTask: '',
			logs: [],
			curriculum: [],
			lastUpdated: 0,
		};
		// The loop keeps the authoritative state in memory and writes it whole; nothing else
		// writes it while the loop runs, so there is no need to re-read before each save.
		let badgeKey = '';
		const update: Updater = async (patch) => {
			state = { ...state, ...patch, lastUpdated: Date.now() };
			try {
				await store.setValue(state);
			} catch (e) {
				throw withKind(e, 'storage');
			}
			// Progress on the toolbar icon, sent only when it changes (most saves change only the task).
			const badge = badgeFor(state);
			if (`${badge.text}|${badge.color}` !== badgeKey) {
				badgeKey = `${badge.text}|${badge.color}`;
				const message: BackgroundMessage = { action: 'SET_BADGE', ...badge };
				browser.runtime.sendMessage(message).catch(() => {
					// The badge is cosmetic; a missing background (e.g. mid-update) must not stop the download.
				});
			}
		};
		download.update = update;

		// A download saved by a version without IDs gets one when it is resumed.
		const downloadId = (run.mode === 'resume' && saved?.downloadId) || crypto.randomUUID();
		const usageIds = () => ({ download_id: downloadId, language: state.language });
		const trackStarted = (curriculum: UdemyCurriculumItem[]) =>
			track('download_started', { ...usageIds(), lectures: lectureCount(curriculum.filter(isVideoLecture).length) });
		const lectureErrors: ErrorKind[] = [];

		try {
			// --- Initialization Phase ---
			// Resume continues saved progress, whatever the status: after a pause or interruption, after
			// an error, and after completion with failed lectures (Retry), which are still incomplete.
			// It starts over only when there is nothing to continue.
			if (run.mode === 'start' || !saved || state.curriculum.length === 0) {
				await update({
					status: 'running',
					courseTitle,
					downloadId,
					// A Resume that has to start over keeps the language of the earlier run.
					...(run.mode === 'start' && { language: run.language.code, languageLabel: run.language.label }),
					totalLectures: 0,
					completedLectures: 0,
					currentTask: 'Fetching Curriculum...',
					errorKind: undefined,
					logs: [],
					curriculum: [],
				});

				let curriculum: UdemyCurriculumItem[] = [];
				try {
					curriculum = await fetchCurriculum(courseId);
				} finally {
					// Also when the list could not be loaded: that is a download that failed, not one that never was.
					trackStarted(curriculum);
				}
				await update({
					totalLectures: curriculum.filter(isVideoLecture).length,
					currentTask: 'Starting download...',
					logs: ['Curriculum loaded'],
					curriculum,
				});
			} else {
				await update({ status: 'running', currentTask: 'Resuming...', downloadId, errorKind: undefined });
			}

			const curriculum = [...state.curriculum];

			for (const item of curriculum) {
				// 1. Check Pause
				if (download.pauseRequested) {
					await update({ status: 'paused', currentTask: 'Paused by user.' });
					// A Resume that arrived during that save cleared the signal: carry on instead of
					// leaving the course marked paused with no loop to resume it.
					if (download.pauseRequested) return;
					await update({ status: 'running', currentTask: 'Resuming...' });
				}

				// Skip non-video items (they have no captions and are not in the total) and finished ones
				if (!isVideoLecture(item) || item.isCompleted) {
					continue;
				}

				// 2. Fetch
				await update({ currentTask: `Processing: ${item.title}` });

				// Only the fetch is guarded here. A failed progress save is a storage problem (e.g. the
				// quota), not a transcript problem: it propagates and stops the run with an error
				// instead of replacing an already-fetched transcript with a failure placeholder.
				let result: TranscriptResult;
				try {
					result = await fetchTranscript(courseId, item.id, state.language);
				} catch (err) {
					console.error(err);
					lectureErrors.push(errorKind(err));
					// Leave the lecture incomplete so Resume or Retry fetches it again, and mark the gap in
					// the ZIP rather than leaving the lecture out silently.
					const reason = err instanceof Error ? err.message : String(err);
					item.failedReason = reason;
					item.markdownContent = `> [Transcript download failed: ${reason}]`;
					await update({ curriculum, logs: [...state.logs, `Failed: ${item.title} (${reason})`] });
					continue;
				}

				item.isCompleted = true;
				item.markdownContent = transcriptMarkdown(result, state.languageLabel);
				item.noTranscript = result.kind !== 'transcript' || !result.markdown;
				delete item.failedReason;

				// 3. Save State (Recoverability)
				await update({ curriculum, completedLectures: state.completedLectures + 1 });
			}

			// --- Finalization ---
			await update({ currentTask: 'Zipping files...' });
			try {
				await generateZip(curriculum, state.courseTitle);
			} catch (e) {
				throw withKind(e, 'zip');
			}

			const failed = failedLectures(curriculum).length;
			const outcome = finishedOutcome(curriculum, lectureErrors);
			await update({
				status: 'completed',
				errorKind: outcome.error_kind,
				currentTask:
					failed > 0
						? `Download Finished. ${failed} lecture(s) failed and are marked in the ZIP.`
						: 'Download Finished',
				logs: [...state.logs, failed > 0 ? `Finished with ${failed} failed lecture(s)` : 'Finished'],
			});
			track('download_finished', {
				...usageIds(),
				...outcome,
				duration: durationRange(Date.now() - startedAt),
			});
		} catch (e) {
			console.error(e);
			// Before saving the error, which fails too if storage is the problem.
			track('download_finished', {
				...usageIds(),
				result: 'error',
				error_kind: errorKind(e),
				duration: durationRange(Date.now() - startedAt),
			});
			const reason = e instanceof Error ? e.message : String(e);
			await update({
				status: 'error',
				errorKind: errorKind(e),
				currentTask: `Error: ${reason}`,
				logs: [...state.logs, `Stopped: ${reason}`],
			});
		}
	};

	return {
		start: (language: CaptionLanguage) => processDownload({ mode: 'start', language }),
		resume: (courseId: number) => processDownload({ mode: 'resume', courseId }),
		/**
		 * Pauses the running download of `courseId` after its current lecture. Only a running loop
		 * can pause; the popup sends Pause to every Udemy tab because the loop may be in a tab other
		 * than the active one, so a Pause for another course (or none running) is ignored.
		 */
		pause: (courseId: number) => {
			if (active && active.courseId === courseId && !active.pauseRequested) {
				active.pauseRequested = true;
				// The loop only stops between lectures; say so instead of looking unresponsive.
				void active.update?.({ status: 'pausing', currentTask: 'Pausing after the current lecture...' });
			}
		},
		/** The course this tab is downloading right now, if any. */
		runningCourseId: (): number | null => active?.courseId ?? null,
	};
};
