import { describe, expect, it } from 'vitest';
import { durationRange, finishedOutcome, lectureCount, lectureShare } from '@/utils/download-report';
import type { UdemyCurriculumItem } from '@/utils/types';

const lecture = (state: Partial<UdemyCurriculumItem>): UdemyCurriculumItem => ({
	_class: 'lecture',
	id: 1,
	title: 'L',
	sort_order: 1,
	type: 'lecture',
	asset: { id: 1, title: 'v', asset_type: 'Video' },
	...state,
});
const done = lecture({ isCompleted: true });
const empty = lecture({ isCompleted: true, noTranscript: true });
const failed = lecture({ failedReason: 'x' });
const article = lecture({ asset: { id: 1, title: 'a', asset_type: 'Article' } });

describe('ranges', () => {
	it.each([
		[0, undefined],
		[1, '1-50'],
		[50, '1-50'],
		[51, '51-200'],
		[200, '51-200'],
		[201, '201+'],
	])('puts %i lectures in %s', (count, range) => {
		expect(lectureCount(count)).toBe(range);
	});

	it.each([
		[59_999, '<1m'],
		[60_000, '1-5m'],
		[5 * 60_000, '5-15m'],
		[15 * 60_000, '15m+'],
	])('puts %i ms in %s', (ms, range) => {
		expect(durationRange(ms)).toBe(range);
	});

	it.each([
		[0, 0, '0'],
		[1, 1000, '1-49'],
		[1, 2, '50-99'],
		[999, 1000, '50-99'],
		[3, 3, '100'],
	])('puts %i of %i in %s', (part, total, range) => {
		expect(lectureShare(part, total)).toBe(range);
	});
});

describe('finishedOutcome', () => {
	it.each([
		['ok', [done, done, article]],
		['partial', [done, empty]],
		['partial', [done, failed]],
		['no_transcripts', [empty, failed]],
		['no_transcripts', [article]],
	])('is %s', (result, curriculum) => {
		expect(finishedOutcome(curriculum, []).result).toBe(result);
	});

	it.each(['> [No Transcript Available]', '> [No German transcript. Available: English, Spanish]'])(
		'recognises a lecture saved without a transcript by an older version: %s',
		(markdownContent) => {
			const old = lecture({ isCompleted: true, markdownContent });
			expect(finishedOutcome([done, old], [])).toMatchObject({ result: 'partial', no_transcript_share: '50-99' });
		},
	);

	it('counts a failed lecture as failed only', () => {
		const item = lecture({ failedReason: 'x', markdownContent: '> [Transcript download failed: x]' });
		expect(finishedOutcome([done, item], [])).toMatchObject({ failed_share: '50-99', no_transcript_share: '0' });
	});

	it('names the most common error', () => {
		expect(finishedOutcome([failed], ['network', 'http_429', 'http_429']).error_kind).toBe('http_429');
	});
});
