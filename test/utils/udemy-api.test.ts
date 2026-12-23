// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorKind } from '@/utils/errors';
import { vttToMarkdown } from '@/utils/helpers';
import type { UdemyCaption, UdemyCurriculumItem } from '@/utils/types';
import {
	courseTitleFromDocumentTitle,
	fetchCaptionLanguages,
	fetchCurriculum,
	fetchTranscript,
	getCourseId,
	isCoursePlayerUrl,
	isVideoLecture,
	listCaptionLanguages,
	pickCaption,
	transcriptMarkdown,
} from '@/utils/udemy-api';
import { type FixtureSet, fixtureJson, fixtureText } from '../helpers';

// Skip the 0.5–1 s politeness delay before every request.
vi.mock('@/utils/helpers', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/utils/helpers')>()),
	randomDelay: vi.fn(async () => {}),
}));

const COURSE_ID = 4242;
const curriculumUrl = (courseId: number) =>
	`https://www.udemy.com/api-2.0/courses/${courseId}/subscriber-curriculum-items/?curriculum_types=chapter%2Clecture%2Cquiz&page_size=1000&fields%5Blecture%5D=title%2Casset&fields%5Bchapter%5D=title`;
const lectureUrl = (courseId: number, lectureId: number) =>
	`https://www.udemy.com/api-2.0/users/me/subscribed-courses/${courseId}/lectures/${lectureId}/?fields%5Blecture%5D=asset&fields%5Basset%5D=captions`;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const text = (body: string, status = 200) => new Response(body, { status });

/** Stubs `fetch` with a URL -> Response router. Unrouted URLs return 404. */
const stubFetch = (routes: Record<string, () => Response | Promise<Response>>) => {
	const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		const route = routes[url];
		return route ? route() : text('not found', 404);
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
};

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

describe('getCourseId', () => {
	const mount = (args: string) => {
		const el = document.createElement('div');
		el.setAttribute('data-module-id', 'course-taking');
		el.setAttribute('data-module-args', args);
		document.body.appendChild(el);
	};

	it('reads courseId from the course-taking module args', () => {
		mount(JSON.stringify({ courseId: 4407214, otherArg: true }));
		expect(getCourseId()).toBe(4407214);
	});

	it.each([
		['the element is missing', null],
		['courseId is missing', '{}'],
		['courseId is a string', '{"courseId":"4407214"}'],
		['args are not JSON', 'not json'],
	])('throws a user-facing error when %s', (_, args) => {
		if (args !== null) mount(args);
		expect(() => getCourseId()).toThrow('Could not find Course ID. Ensure you are on the Course Learning Page.');
	});
});

describe('isCoursePlayerUrl', () => {
	it.each([
		'https://www.udemy.com/course/touch-typing/learn',
		'https://www.udemy.com/course/touch-typing/learn/lecture/123#overview',
		'https://www.udemy.com/course/touch-typing/learn/quiz/456?start=0',
	])('accepts %s', (url) => {
		expect(isCoursePlayerUrl(url)).toBe(true);
	});

	it.each([
		'https://www.udemy.com/course/touch-typing/',
		'https://www.udemy.com/course/learn/',
		'https://www.udemy.com/course/learn-typing/',
		'https://www.udemy.com/course/touch-typing/?next=/learn/lecture/123',
	])('rejects %s', (url) => {
		expect(isCoursePlayerUrl(url)).toBe(false);
	});
});

describe('fetchCurriculum', () => {
	it.each<FixtureSet>(['course-a', 'course-b'])('maps the %s curriculum', async (set) => {
		const raw = fixtureJson(set, 'curriculum.json');
		const fetchMock = stubFetch({ [curriculumUrl(COURSE_ID)]: () => json(raw) });

		const items = await fetchCurriculum(COURSE_ID);

		expect(fetchMock).toHaveBeenCalledExactlyOnceWith(curriculumUrl(COURSE_ID));
		expect(items).toHaveLength(raw.results.length);
		expect(items.map((i) => i.type)).toEqual(raw.results.map((r: any) => r._class));
		expect(items.map((i) => i.title)).toEqual(raw.results.map((r: any) => r.title));
		expect(items.every((i) => i.isCompleted === false)).toBe(true);
		expect(items.filter((i) => i.type === 'lecture').every((i) => i.asset?.asset_type === 'Video')).toBe(true);
	});

	it('maps unknown _class values to "other"', async () => {
		const results = [
			{ _class: 'practice', id: 1, title: 'x' },
			{ _class: 'lecture', id: 2, title: 'L', asset: { id: 2, title: 'v', asset_type: 'Video' } },
		];
		stubFetch({ [curriculumUrl(COURSE_ID)]: () => json({ results }) });
		expect((await fetchCurriculum(COURSE_ID)).map((i) => i.type)).toEqual(['other', 'lecture']);
	});

	it('throws on a non-OK response', async () => {
		stubFetch({ [curriculumUrl(COURSE_ID)]: () => text('forbidden', 403) });
		await expect(fetchCurriculum(COURSE_ID)).rejects.toThrow('Curriculum API Error: 403');
	});

	it('follows pagination via `next`', async () => {
		const page2Url = 'https://www.udemy.com/api-2.0/courses/4242/subscriber-curriculum-items/?page=2';
		stubFetch({
			[curriculumUrl(COURSE_ID)]: () =>
				json({ count: 2, next: page2Url, results: [{ _class: 'chapter', id: 1, title: 'Page 1' }] }),
			[page2Url]: () => json({ count: 2, next: null, results: [{ _class: 'chapter', id: 2, title: 'Page 2' }] }),
		});
		expect((await fetchCurriculum(COURSE_ID)).map((i) => i.title)).toEqual(['Page 1', 'Page 2']);
	});

	it('throws instead of looping when `next` repeats a page', async () => {
		const fetchMock = stubFetch({
			[curriculumUrl(COURSE_ID)]: () =>
				json({ next: curriculumUrl(COURSE_ID), results: [{ _class: 'chapter', id: 1, title: 'Page 1' }] }),
		});
		await expect(fetchCurriculum(COURSE_ID)).rejects.toThrow('Curriculum pagination loops back');
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('throws when a later page fails', async () => {
		const page2Url = 'https://www.udemy.com/api-2.0/courses/4242/subscriber-curriculum-items/?page=2';
		stubFetch({
			[curriculumUrl(COURSE_ID)]: () =>
				json({ next: page2Url, results: [{ _class: 'chapter', id: 1, title: 'Page 1' }] }),
			[page2Url]: () => text('busy', 503),
		});
		await expect(fetchCurriculum(COURSE_ID)).rejects.toThrow('Curriculum API Error: 503');
	});

	it.each<[string, () => Response]>([
		['is not JSON', () => text('<!DOCTYPE html>')],
		['is null', () => json(null)],
		['has no results list', () => json({ items: [] })],
		[
			'has lectures under another class',
			() =>
				json({
					results: [
						{ _class: 'chapter', id: 1, title: 'C' },
						{ _class: 'video_lecture', id: 2, title: 'L' },
					],
				}),
		],
		['has no asset types', () => json({ results: [{ _class: 'lecture', id: 1, title: 'L', asset: { id: 1 } }] })],
	])('rejects when the response %s', async (_case, response) => {
		stubFetch({ [curriculumUrl(COURSE_ID)]: response });
		await expect(fetchCurriculum(COURSE_ID)).rejects.toThrow('lecture list in an unexpected format');
	});

	it('rejects when videos have an unknown type', async () => {
		const results = ['Article', 'VideoV2'].map((asset_type, id) => ({
			_class: 'lecture',
			id,
			title: 'L',
			asset: { id, title: 'a', asset_type },
		}));
		stubFetch({ [curriculumUrl(COURSE_ID)]: () => json({ results }) });
		await expect(fetchCurriculum(COURSE_ID)).rejects.toThrow('lecture list in an unexpected format');
	});

	it('accepts a course without videos', async () => {
		const results = [{ _class: 'lecture', id: 1, title: 'L', asset: { id: 1, title: 'a', asset_type: 'Article' } }];
		stubFetch({ [curriculumUrl(COURSE_ID)]: () => json({ results }) });
		expect(await fetchCurriculum(COURSE_ID)).toHaveLength(1);
	});

	it('accepts a course where only some items are unusual', async () => {
		const results = [
			{ _class: 'practice', id: 1, title: 'New item class' },
			{ _class: 'lecture', id: 2, title: 'No asset' },
			{ _class: 'lecture', id: 3, title: 'Video', asset: { id: 3, title: 'v', asset_type: 'Video' } },
		];
		stubFetch({ [curriculumUrl(COURSE_ID)]: () => json({ results }) });
		expect((await fetchCurriculum(COURSE_ID)).filter(isVideoLecture).map((i) => i.id)).toEqual([3]);
	});

	it.each<[string, unknown[]]>([
		['is empty', []],
		['has no lectures', [{ _class: 'chapter', id: 1, title: 'C' }]],
	])('accepts a curriculum that %s', async (_case, results) => {
		stubFetch({ [curriculumUrl(COURSE_ID)]: () => json({ results }) });
		expect(await fetchCurriculum(COURSE_ID)).toHaveLength(results.length);
	});

	it('keeps a connection lost while reading the body as a network error', async () => {
		const response = json({});
		vi.spyOn(response, 'json').mockRejectedValue(new TypeError('NetworkError'));
		stubFetch({ [curriculumUrl(COURSE_ID)]: () => response });
		await expect(fetchCurriculum(COURSE_ID)).rejects.toThrow('NetworkError');
	});
});

describe('fetchTranscript', () => {
	type Routes = Record<string, () => Response | Promise<Response>>;
	/** Routes the fixture's lecture and en_US VTT URLs; `overrides` can replace either. */
	const setup = (set: FixtureSet, overrides: (urls: { lecture: string; vtt: string }) => Routes = () => ({})) => {
		const lecture = fixtureJson(set, 'lecture.json');
		const enUrl = lecture.asset.captions.find((c: any) => c.locale_id === 'en_US').url;
		const urls = { lecture: lectureUrl(COURSE_ID, lecture.id), vtt: enUrl };
		const fetchMock = stubFetch({
			[urls.lecture]: () => json(lecture),
			[urls.vtt]: () => text(fixtureText(set, 'captions.vtt')),
			...overrides(urls),
		});
		return { lecture, enUrl, fetchMock };
	};

	it.each<FixtureSet>(['course-a', 'course-b'])('returns the en_US transcript for %s', async (set) => {
		const { lecture, enUrl, fetchMock } = setup(set);

		const result = await fetchTranscript(COURSE_ID, lecture.id, 'en');

		expect(result).toEqual({ kind: 'transcript', markdown: vttToMarkdown(fixtureText(set, 'captions.vtt')) });
		expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([lectureUrl(COURSE_ID, lecture.id), enUrl]);
	});

	it('picks en_US out of many locales (course-b: 8th of 10)', async () => {
		const { lecture, fetchMock } = setup('course-b');
		expect(lecture.asset.captions).toHaveLength(10);
		await fetchTranscript(COURSE_ID, lecture.id, 'en');
		expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/en_US/');
	});

	it.each([403, 429, 503])('rejects when the lecture request fails with HTTP %i', async (status) => {
		const { lecture } = setup('course-a', (urls) => ({ [urls.lecture]: () => text('nope', status) }));
		await expect(fetchTranscript(COURSE_ID, lecture.id, 'en')).rejects.toThrow(`Lecture API Error: ${status}`);
	});

	// Intended asymmetry with the HTTP-error case above: a thrown error propagates instead of
	// returning a "no captions" result. content.ts catches it per lecture, logs it and leaves `isCompleted` unset, so
	// the lecture is retried on Resume. Returning null would permanently record a transient network
	// failure as "[No Transcript Available]".
	it('rejects when the lecture request throws', async () => {
		const { lecture } = setup('course-a', (urls) => ({
			[urls.lecture]: () => {
				throw new TypeError('NetworkError');
			},
		}));
		await expect(fetchTranscript(COURSE_ID, lecture.id, 'en')).rejects.toThrow('NetworkError');
	});

	it.each<[string, unknown]>([
		['an empty list', []],
		['null', null],
		['only a track without a URL', [{ locale_id: 'en_US', source: 'auto', url: null }]],
	])('reports no captions when the lecture has %s', async (_case, captions) => {
		stubFetch({ [lectureUrl(COURSE_ID, 1)]: () => json({ asset: { captions } }) });
		expect(await fetchTranscript(COURSE_ID, 1, 'en')).toEqual({ kind: 'no-captions' });
	});

	it.each<[string, () => Response]>([
		['is not JSON', () => text('<!DOCTYPE html>')],
		['has no asset', () => json({ _class: 'lecture', id: 1 })],
		['has no captions field', () => json({ asset: { _class: 'asset', id: 1 } })],
		['has captions that are not a list', () => json({ asset: { captions: { en_US: 'x' } } })],
		['has tracks without a locale_id', () => json({ asset: { captions: [{ language: 'en', url: 'x' }] } })],
		['has tracks without a url field', () => json({ asset: { captions: [{ locale_id: 'en_US', href: 'x' }] } })],
	])('rejects when the lecture response %s', async (_case, response) => {
		stubFetch({ [lectureUrl(COURSE_ID, 1)]: response });
		await expect(fetchTranscript(COURSE_ID, 1, 'en')).rejects.toThrow('caption list in an unexpected format');
	});

	it.each(['{"cues":[]}', '<!DOCTYPE html><!-- error page --><p>Sorry</p>'])(
		'rejects when the caption file is not a caption file: %s',
		async (body) => {
			const { lecture } = setup('course-a', (urls) => ({ [urls.vtt]: () => text(body) }));
			await expect(fetchTranscript(COURSE_ID, lecture.id, 'en')).rejects.toThrow(
				'caption file in an unexpected format',
			);
		},
	);

	it('accepts a caption file without the header', async () => {
		const { lecture } = setup('course-a', (urls) => ({ [urls.vtt]: () => text('00:01.000 --> 00:02.000\nHello.\n') }));
		expect(await fetchTranscript(COURSE_ID, lecture.id, 'en')).toEqual({ kind: 'transcript', markdown: 'Hello.' });
	});

	it.each(['', 'WEBVTT\n'])('accepts an empty caption file (%j)', async (vtt) => {
		const { lecture } = setup('course-a', (urls) => ({ [urls.vtt]: () => text(vtt) }));
		expect(await fetchTranscript(COURSE_ID, lecture.id, 'en')).toEqual({ kind: 'transcript', markdown: '' });
	});

	it('reports the available languages when the chosen one is missing', async () => {
		const lecture = fixtureJson('course-a', 'lecture.json');
		stubFetch({ [lectureUrl(COURSE_ID, lecture.id)]: () => json(lecture) });
		expect(await fetchTranscript(COURSE_ID, lecture.id, 'de')).toEqual({
			kind: 'language-missing',
			available: ['English'],
		});
	});

	it('downloads the chosen language', async () => {
		const lecture = fixtureJson('course-b', 'lecture.json');
		const de = lecture.asset.captions.find((c: any) => c.locale_id === 'de_DE');
		const fetchMock = stubFetch({
			[lectureUrl(COURSE_ID, lecture.id)]: () => json(lecture),
			[de.url]: () => text(fixtureText('course-b', 'captions.vtt')),
		});
		expect((await fetchTranscript(COURSE_ID, lecture.id, 'de')).kind).toBe('transcript');
		expect(fetchMock).toHaveBeenLastCalledWith(de.url);
	});

	it('rejects when the VTT request fails', async () => {
		const { lecture, enUrl, fetchMock } = setup('course-a', (urls) => ({ [urls.vtt]: () => text('gone', 410) }));
		await expect(fetchTranscript(COURSE_ID, lecture.id, 'en')).rejects.toThrow('Caption download error: 410');
		expect(fetchMock).toHaveBeenLastCalledWith(enUrl);
	});

	it('rejects when the VTT request throws', async () => {
		const { lecture, enUrl, fetchMock } = setup('course-a', (urls) => ({
			[urls.vtt]: () => {
				throw new TypeError('NetworkError');
			},
		}));
		await expect(fetchTranscript(COURSE_ID, lecture.id, 'en')).rejects.toThrow('NetworkError');
		expect(fetchMock).toHaveBeenLastCalledWith(enUrl);
	});

	it('accepts other English locales such as en_GB', async () => {
		const lecture = fixtureJson('course-a', 'lecture.json');
		const caption = lecture.asset.captions[0];
		caption.locale_id = 'en_GB';
		caption.url = caption.url.replace('/en_US/', '/en_GB/');
		stubFetch({
			[lectureUrl(COURSE_ID, lecture.id)]: () => json(lecture),
			[caption.url]: () => text(fixtureText('course-a', 'captions.vtt')),
		});
		expect(await fetchTranscript(COURSE_ID, lecture.id, 'en')).toEqual({
			kind: 'transcript',
			markdown: vttToMarkdown(fixtureText('course-a', 'captions.vtt')),
		});
	});
});

describe('error kinds', () => {
	const kindOf = (promise: Promise<unknown>) =>
		promise.then(
			() => 'no error',
			(e) => errorKind(e),
		);
	const captionUrl = 'https://captions.example/en.vtt';
	const lectureWithCaption = () => json({ asset: { captions: [{ locale_id: 'en_US', url: captionUrl }] } });
	const offline = () => {
		throw new TypeError('Failed to fetch');
	};

	it.each<[string, () => Response]>([
		['network', offline],
		['http_401_403', () => text('', 401)],
		['http_401_403', () => text('', 403)],
		['http_404', () => text('', 404)],
		['http_429', () => text('', 429)],
		['http_5xx', () => text('', 503)],
		['http_other', () => text('', 418)],
	])('gives %s to every kind of request', async (kind, response) => {
		stubFetch({ [curriculumUrl(COURSE_ID)]: response, [lectureUrl(COURSE_ID, 1)]: response });
		expect(await kindOf(fetchCurriculum(COURSE_ID))).toBe(kind);
		expect(await kindOf(fetchTranscript(COURSE_ID, 1, 'en'))).toBe(kind);

		stubFetch({ [lectureUrl(COURSE_ID, 1)]: lectureWithCaption, [captionUrl]: response });
		expect(await kindOf(fetchTranscript(COURSE_ID, 1, 'en'))).toBe(kind);
	});

	it('tells the unexpected formats apart', async () => {
		stubFetch({
			[curriculumUrl(COURSE_ID)]: () => json({}),
			[lectureUrl(COURSE_ID, 1)]: () => json({}),
			[lectureUrl(COURSE_ID, 2)]: lectureWithCaption,
			[captionUrl]: () => text('{}'),
		});
		expect(await kindOf(fetchCurriculum(COURSE_ID))).toBe('curriculum_shape');
		expect(await kindOf(fetchTranscript(COURSE_ID, 1, 'en'))).toBe('captions_shape');
		expect(await kindOf(fetchTranscript(COURSE_ID, 2, 'en'))).toBe('captions_shape');
	});

	it('gives a missing course ID its own kind, and unknown errors "other"', async () => {
		expect(await kindOf(Promise.resolve().then(getCourseId))).toBe('course_id_missing');
		expect(errorKind(new TypeError('x is undefined'))).toBe('other');
	});
});

describe('transcriptMarkdown', () => {
	it('returns the transcript', () => {
		expect(transcriptMarkdown({ kind: 'transcript', markdown: 'Hello.' }, 'English')).toBe('Hello.');
	});

	it('marks an empty transcript and a lecture without captions alike', () => {
		expect(transcriptMarkdown({ kind: 'transcript', markdown: '' }, 'English')).toBe('> [No Transcript Available]');
		expect(transcriptMarkdown({ kind: 'no-captions' }, 'English')).toBe('> [No Transcript Available]');
	});

	it('names the missing language and the available ones', () => {
		expect(transcriptMarkdown({ kind: 'language-missing', available: ['English', 'Spanish'] }, 'German')).toBe(
			'> [No German transcript. Available: English, Spanish]',
		);
	});
});

describe('listCaptionLanguages', () => {
	const track = (locale_id: string, source: string, video_label?: string): UdemyCaption => ({
		locale_id,
		source,
		video_label,
		url: `https://captions.example/${locale_id}.vtt`,
	});

	it('lists course-b languages by label without the [Auto] marker', () => {
		const languages = listCaptionLanguages(fixtureJson('course-b', 'lecture.json').asset.captions);
		expect(languages.map((l) => l.label)).toEqual([
			'Czech',
			'Dutch',
			'English',
			'French',
			'German',
			'Indonesian',
			'Korean',
			'Portuguese',
			'Spanish',
			'Turkish',
		]);
		expect(languages.every((l) => l.auto)).toBe(true);
		expect(languages.find((l) => l.label === 'German')?.code).toBe('de');
	});

	it('merges locales of one language and marks it manual if any track is', () => {
		expect(
			listCaptionLanguages([track('en_US', 'auto', 'English [Auto]'), track('en_GB', 'manual', 'English (UK)')]),
		).toEqual([{ code: 'en', label: 'English (UK)', auto: false }]);
	});

	it('falls back to the language name when a track has no label', () => {
		expect(listCaptionLanguages([track('fr_FR', 'manual')])).toEqual([{ code: 'fr', label: 'French', auto: false }]);
	});

	it('leaves out tracks without a URL', () => {
		expect(listCaptionLanguages([{ ...track('fr_FR', 'manual', 'French'), url: undefined }])).toEqual([]);
	});
});

describe('fetchCaptionLanguages', () => {
	const video = (id: number) => ({
		_class: 'lecture',
		id,
		title: `L${id}`,
		asset: { id, title: 'v', asset_type: 'Video' },
	});

	it('reads the first video lecture that has captions', async () => {
		const fetchMock = stubFetch({
			[curriculumUrl(COURSE_ID)]: () =>
				json({ results: [{ _class: 'chapter', id: 1, title: 'C' }, video(10), video(11), video(12)] }),
			[lectureUrl(COURSE_ID, 10)]: () => json({ asset: { captions: [] } }),
			[lectureUrl(COURSE_ID, 11)]: () => json(fixtureJson('course-a', 'lecture.json')),
		});
		expect(await fetchCaptionLanguages(COURSE_ID)).toEqual([{ code: 'en', label: 'English', auto: false }]);
		expect(fetchMock).not.toHaveBeenCalledWith(lectureUrl(COURSE_ID, 12));
	});

	it('gives up after three lectures without captions', async () => {
		const fetchMock = stubFetch({
			[curriculumUrl(COURSE_ID)]: () => json({ results: [video(1), video(2), video(3), video(4)] }),
			...Object.fromEntries(
				[1, 2, 3, 4].map((id) => [lectureUrl(COURSE_ID, id), () => json({ asset: { captions: [] } })]),
			),
		});
		expect(await fetchCaptionLanguages(COURSE_ID)).toEqual([]);
		expect(fetchMock).not.toHaveBeenCalledWith(lectureUrl(COURSE_ID, 4));
	});
});

describe('pickCaption', () => {
	const track = (locale_id: string, source: string): UdemyCaption => ({
		locale_id,
		source,
		url: `https://captions.example/${locale_id}-${source}.vtt`,
	});

	it('matches any locale of the language', () => {
		expect(pickCaption([track('de_DE', 'auto'), track('en_AU', 'auto')], 'en')?.locale_id).toBe('en_AU');
	});

	it('prefers a manual track over an auto-generated one', () => {
		const manual = track('en_GB', 'manual');
		expect(pickCaption([track('en_US', 'auto'), manual], 'en')).toBe(manual);
	});

	it('picks the only English track among many auto tracks (course-b)', () => {
		const { captions } = fixtureJson('course-b', 'lecture.json').asset;
		expect(pickCaption(captions, 'en')?.locale_id).toBe('en_US');
	});

	it('skips tracks without a URL', () => {
		const noUrl = { ...track('en_US', 'manual'), url: undefined };
		const auto = track('en_US', 'auto');
		expect(pickCaption([noUrl, auto], 'en')).toBe(auto);
	});

	it('returns null when no track is in the language', () => {
		expect(pickCaption([track('fr_FR', 'auto')], 'en')).toBeNull();
	});
});

describe('isVideoLecture', () => {
	const item = (type: UdemyCurriculumItem['type'], asset_type?: string): UdemyCurriculumItem => ({
		_class: type,
		id: 1,
		title: 'x',
		sort_order: 0,
		type,
		asset: asset_type ? { id: 1, title: 'x', asset_type } : undefined,
	});

	it('accepts video lectures', () => {
		expect(isVideoLecture(item('lecture', 'Video'))).toBe(true);
	});

	it.each(['Article', 'E-Book', 'File', 'Presentation'])('rejects %s lectures', (assetType) => {
		expect(isVideoLecture(item('lecture', assetType))).toBe(false);
	});

	it('rejects lectures without an asset, chapters and quizzes', () => {
		expect(isVideoLecture(item('lecture'))).toBe(false);
		expect(isVideoLecture(item('chapter'))).toBe(false);
		expect(isVideoLecture(item('quiz', 'Video'))).toBe(false);
	});
});

describe('courseTitleFromDocumentTitle', () => {
	it.each([
		['Course: Touch Typing Mastery | Udemy', 'Touch Typing Mastery'],
		['Course: Python: The Complete Guide | Udemy', 'Python: The Complete Guide'],
		['Touch Typing Mastery | Udemy', 'Touch Typing Mastery'],
		['Coursework Basics | Udemy', 'Coursework Basics'],
		['Course:Design Basics | Udemy', 'Course:Design Basics'],
		['Course: Data Science | Machine Learning | Udemy', 'Data Science | Machine Learning'],
		['', ''],
	])('%j -> %j', (input, expected) => {
		expect(courseTitleFromDocumentTitle(input)).toBe(expected);
	});
});
