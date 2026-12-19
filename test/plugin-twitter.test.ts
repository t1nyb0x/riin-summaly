import * as cheerio from 'cheerio';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/utils/got.js', () => ({ getJson: vi.fn(), scpaping: vi.fn() }));

import { getJson, scpaping } from '@/utils/got.js';
import { buildSummary, parseFx, parseVx, parseXPage, summarize, test as matchTest } from '@/plugins/twitter.js';

const getJsonMock = vi.mocked(getJson);
const scpapingMock = vi.mocked(scpaping);

const AVATAR = 'https://pbs.twimg.com/profile_images/123/abc';
const PHOTO1 = 'https://pbs.twimg.com/media/img1.jpg';
const PHOTO2 = 'https://pbs.twimg.com/media/img2.jpg';
const VIDEO_THUMB = 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/v.jpg';

function fx(over: Record<string, unknown> = {}) {
	return {
		code: 200,
		message: 'OK',
		tweet: {
			id: '20',
			text: 'just setting up my twttr',
			author: { name: 'jack', screen_name: 'jack', avatar_url: `${AVATAR}_200x200.jpg` },
			...over,
		},
	};
}

function vxBody(over: Record<string, unknown> = {}) {
	return {
		tweetID: '20',
		text: 'just setting up my twttr',
		user_name: 'jack',
		user_profile_image_url: `${AVATAR}_normal.jpg`,
		media_extended: [],
		possibly_sensitive: false,
		...over,
	};
}

function xPage(image: string, ogUrl = 'https://x.com/jack/status/20') {
	return cheerio.load(`<head>
		<meta property="og:url" content="${ogUrl}"/>
		<meta property="og:title" content="jack (@jack) on X"/>
		<meta property="og:description" content="just setting up my twttr"/>
		<meta property="og:image" content="${image}"/>
	</head>`);
}

describe('twitter (X) プラグイン', () => {
	test('test() は (twitter|x).com/<user>/status/<id> にマッチする', () => {
		expect(matchTest(new URL('https://twitter.com/jack/status/20'))).toBe(true);
		expect(matchTest(new URL('https://x.com/jack/status/1234567890123456789'))).toBe(true);
		expect(matchTest(new URL('https://x.com/jack'))).toBe(false);
		expect(matchTest(new URL('https://mobile.twitter.com/jack/status/20'))).toBe(false);
		expect(matchTest(new URL('https://x.com/i/lists/123'))).toBe(false);
		expect(matchTest(new URL('https://example.com/x.com/jack/status/20'))).toBe(false);
	});

	describe.each([
		{
			label: 'fx',
			parse: parseFx,
			base: fx(),
			media: fx({
				media: { all: [
					{ type: 'photo', url: `${PHOTO1}?name=orig` },
					{ type: 'photo', url: `${PHOTO2}?name=orig` },
				] },
			}),
			video: fx({
				media: { all: [
					{ type: 'photo', url: `${PHOTO1}?name=orig` },
					{ type: 'video', url: 'https://video.twimg.com/v.mp4', thumbnail_url: VIDEO_THUMB },
				] },
			}),
			sensitive: fx({ possibly_sensitive: true }),
			sparse: { tweet: { id: '20', text: 'orphan', author: null, media: { all: [null, { type: 'photo' }] } } },
		},
		{
			label: 'vx',
			parse: parseVx,
			base: vxBody(),
			media: vxBody({ media_extended: [{ type: 'image', url: PHOTO1 }, { type: 'image', url: PHOTO2 }] }),
			video: vxBody({
				media_extended: [
					{ type: 'image', url: PHOTO1 },
					{ type: 'video', url: 'https://video.twimg.com/v.mp4', thumbnail_url: VIDEO_THUMB },
				],
			}),
			sensitive: vxBody({ possibly_sensitive: true }),
			sparse: { tweetID: '20', text: 'orphan', media_extended: [null, { type: 'image' }] },
		},
	])('$label のレスポンス', ({ parse, base, media, video, sensitive, sparse }) => {
		const summaryOf = (json: unknown) => buildSummary(parse('20', json)!);

		test('テキストのみ: アバターの原寸が thumbnail、player は null', () => {
			const s = summaryOf(base);
			expect(s.title).toBe('jack on X');
			expect(s.description).toBe('just setting up my twttr');
			expect(s.icon).toBe('https://abs.twimg.com/favicons/twitter.3.ico');
			expect(s.sitename).toBe('X');
			expect(s.thumbnail).toBe(`${AVATAR}.jpg`);
			expect(s.sensitive).toBe(false);
			expect(s.medias).toBeUndefined();
			expect(s.player).toEqual({ url: null, width: null, height: null, allow: [] });
		});

		test('複数画像: medias に全画像、thumbnail に先頭', () => {
			const s = summaryOf(media);
			expect(s.medias).toEqual([PHOTO1, PHOTO2]);
			expect(s.thumbnail).toBe(PHOTO1);
		});

		test('動画: 動画サムネを thumbnail に優先し、medias には画像だけ入れる', () => {
			const s = summaryOf(video);
			expect(s.thumbnail).toBe(VIDEO_THUMB);
			expect(s.medias).toEqual([PHOTO1]);
		});

		test('possibly_sensitive を sensitive にマップ', () => {
			expect(summaryOf(sensitive).sensitive).toBe(true);
		});

		test('欠損フィールドがあっても落ちない', () => {
			const s = summaryOf(sparse);
			expect(s.title).toBe('X');
			expect(s.description).toBe('orphan');
			expect(s.thumbnail).toBeNull();
			expect(s.medias).toBeUndefined();
		});

		test('投稿 ID が要求と違う / 形が不正なら null', () => {
			expect(parse('21', base)).toBeNull();
			for (const bad of [null, 'text', 42, {}, { code: 404, tweet: null }]) {
				expect(parse('20', bad)).toBeNull();
			}
		});
	});

	test('長文は 300 字で切る', () => {
		const s = buildSummary(parseFx('20', fx({ text: 'a'.repeat(1000) }))!);
		expect(s.description).toBe('a'.repeat(300) + '...');
	});

	describe('X 本体の OGP', () => {
		test('アバターなら thumbnail に使う', () => {
			const s = parseXPage('20', xPage(`${AVATAR}_400x400.jpg`));
			expect(s!.title).toBe('jack (@jack) on X');
			expect(s!.description).toBe('just setting up my twttr');
			expect(s!.thumbnail).toBe(`${AVATAR}_400x400.jpg`);
		});

		test.each([PHOTO1, 'https://jf.x.com/images/media-preview/20', 'https://evil.example/pbs.twimg.com/profile_images/a.jpg'])(
			'センシティブ判定ができないため投稿画像は出さない: %s', (image) => {
				const s = parseXPage('20', xPage(image));
				expect(s!.thumbnail).toBeNull();
				expect(s!.medias).toBeUndefined();
			});

		test('OGP が無い / 別の投稿なら null', () => {
			expect(parseXPage('20', cheerio.load('<title>X</title>'))).toBeNull();
			expect(parseXPage('20', xPage(PHOTO1, 'https://x.com/jack/status/201'))).toBeNull();
			expect(parseXPage('20', xPage(PHOTO1, ''))).toBeNull();
		});
	});

	describe('取得順', () => {
		const url = new URL('https://twitter.com/jack/status/20?s=20');

		beforeEach(() => {
			getJsonMock.mockReset();
			scpapingMock.mockReset();
		});

		test('fx が成功したら他を呼ばない', async () => {
			getJsonMock.mockResolvedValueOnce(fx());
			expect((await summarize(url))!.title).toBe('jack on X');
			expect(getJsonMock.mock.calls.map(c => c[0])).toEqual(['https://api.fxtwitter.com/status/20']);
			expect(scpapingMock).not.toHaveBeenCalled();
		});

		test.each([
			['例外', () => getJsonMock.mockRejectedValueOnce(new Error('Rejected by type filter text/html'))],
			['別の投稿', () => getJsonMock.mockResolvedValueOnce(fx({ id: '99' }))],
		])('fx が%sなら vx を使う', async (_label, failFx) => {
			failFx();
			getJsonMock.mockResolvedValueOnce(vxBody());
			expect((await summarize(url))!.title).toBe('jack on X');
			expect(getJsonMock.mock.calls[1][0]).toBe('https://api.vxtwitter.com/i/status/20');
			expect(scpapingMock).not.toHaveBeenCalled();
		});

		test('fx / vx とも失敗したら X 本体を Twitterbot UA で取得する', async () => {
			getJsonMock.mockRejectedValue(new Error('down'));
			scpapingMock.mockResolvedValueOnce({ $: xPage(PHOTO1) } as Awaited<ReturnType<typeof scpaping>>);
			const s = await summarize(url);
			expect(s!.description).toBe('just setting up my twttr');
			expect(s!.thumbnail).toBeNull();
			const [target, opts] = scpapingMock.mock.calls[0];
			expect(target).toBe('https://x.com/jack/status/20');
			expect(opts!.pinnedUserAgent).toBe('Twitterbot/1.0');
		});

		test('全滅したら X 本体のエラーを投げる', async () => {
			getJsonMock.mockRejectedValue(new Error('down'));
			scpapingMock.mockRejectedValueOnce(new Error('404 Not Found'));
			await expect(summarize(url)).rejects.toThrow('404 Not Found');
		});

		test('タイムアウトは 5 秒を上限にし、より短い指定は尊重する', async () => {
			getJsonMock.mockResolvedValue(fx());
			await summarize(url, { responseTimeout: 20000, operationTimeout: 1000 });
			expect(getJsonMock.mock.calls[0][2]).toMatchObject({ responseTimeout: 5000, operationTimeout: 1000 });
		});
	});
});
