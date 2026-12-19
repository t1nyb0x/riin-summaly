/**
 * X (旧 Twitter) プラグイン。
 *
 * `(twitter|x).com/<user>/status/<id>` の投稿を、次の順に試して取得する。
 * 1. FxTwitter の JSON API (`api.fxtwitter.com`)
 * 2. vxTwitter の JSON API (`api.vxtwitter.com`)
 * 3. X 本体の OGP (`Twitterbot/1.0` UA で取得)
 *
 * X の widget 用 CDN (`cdn.syndication.twimg.com`) は 403 を返すようになったため使わない。
 *
 * **プライバシー**: 1 と 2 は第三者のサービスで、投稿 ID とサーバの IP が渡る。
 *
 * **player は null** で返す: Misskey 側に「ポストを展開する」機能があり、iframe player を返すと
 * 重複表示になるため。
 */

import type * as cheerio from 'cheerio';
import type Summary from '@/summary.js';
import type { GeneralScrapingOptions } from '@/general.js';
import { clip } from '@/utils/clip.js';
import { getJson, scpaping } from '@/utils/got.js';

export const name = 'twitter';

const STATUS_RE = /^\/([^/]+)\/status\/(\d+)/;

const ICON_URL = 'https://abs.twimg.com/favicons/twitter.3.ico';

/** 最大 3 経路を直列に試すため、1 経路の待ち時間をデフォルト (20 秒 / 60 秒) より短くする */
const ATTEMPT_TIMEOUT_MS = 5000;

const DESCRIPTION_MAX = 300;

export type Post = {
	name: string | null;
	text: string | null;
	avatar: string | null;
	/** `image` は写真なら本体、動画 / GIF ならサムネイルの URL */
	media: { kind: 'photo' | 'video'; image: string }[];
	sensitive: boolean;
};

export function test(url: URL): boolean {
	return /^(?:twitter|x)\.com$/.test(url.hostname) && STATUS_RE.test(url.pathname);
}

function asRecord(v: unknown): Record<string, unknown> | null {
	return typeof v === 'object' && v !== null ? v as Record<string, unknown> : null;
}

function asString(v: unknown): string | null {
	return typeof v === 'string' && v !== '' ? v : null;
}

/** 縮小版を指す接尾辞 (`_normal` / `_200x200`) を外して原寸のアバター URL にする */
function originalAvatar(v: unknown): string | null {
	return asString(v)?.replace(/_(?:normal|200x200)\./, '.') ?? null;
}

function parseMedia(list: unknown, photoType: string): Post['media'] {
	if (!Array.isArray(list)) return [];
	return list.flatMap((item: unknown): Post['media'] => {
		const m = asRecord(item);
		if (m == null) return [];
		const isPhoto = m.type === photoType;
		// fx は写真 URL に `?name=orig` (原寸) を付けるので外す
		const image = isPhoto ? asString(m.url)?.replace(/\?name=orig$/, '') : asString(m.thumbnail_url);
		return image ? [{ kind: isPhoto ? 'photo' : 'video', image }] : [];
	});
}

/** FxTwitter のレスポンスを解釈する。形が不正、または要求と違う投稿なら null */
export function parseFx(id: string, json: unknown): Post | null {
	const tweet = asRecord(asRecord(json)?.tweet);
	if (tweet == null || tweet.id !== id) return null;
	const author = asRecord(tweet.author);
	return {
		name: asString(author?.name),
		text: asString(tweet.text),
		avatar: originalAvatar(author?.avatar_url),
		media: parseMedia(asRecord(tweet.media)?.all, 'photo'),
		sensitive: tweet.possibly_sensitive === true,
	};
}

/** vxTwitter のレスポンスを解釈する。形が不正、または要求と違う投稿なら null */
export function parseVx(id: string, json: unknown): Post | null {
	const tweet = asRecord(json);
	if (tweet == null || tweet.tweetID !== id) return null;
	return {
		name: asString(tweet.user_name),
		text: asString(tweet.text),
		avatar: originalAvatar(tweet.user_profile_image_url),
		media: parseMedia(tweet.media_extended, 'image'),
		sensitive: tweet.possibly_sensitive === true,
	};
}

export function buildSummary(post: Post): Summary {
	const photos = post.media.filter(m => m.kind === 'photo').map(m => m.image);
	const video = post.media.find(m => m.kind === 'video')?.image;

	return {
		title: post.name ? `${post.name} on X` : 'X',
		icon: ICON_URL,
		description: post.text ? clip(post.text, DESCRIPTION_MAX) : null,
		thumbnail: video ?? photos.at(0) ?? post.avatar,
		sitename: 'X',
		sensitive: post.sensitive,
		player: { url: null, width: null, height: null, allow: [] },
		activityPub: null,
		fediverseCreator: null,
		...(photos.length > 0 ? { medias: photos } : {}),
	};
}

/**
 * X 本体の OGP から Summary を組み立てる。OGP が無い、または `og:url` が要求した投稿を指していなければ null。
 *
 * この経路ではセンシティブな投稿かどうか判定できないため、投稿の画像は出さず、
 * `og:image` がアバターのときだけ thumbnail に使う。
 */
export function parseXPage(id: string, $: cheerio.CheerioAPI): Summary | null {
	const og = (key: string) => asString($(`meta[property="og:${key}"]`).attr('content'));

	const title = og('title');
	if (title == null) return null;
	if (!new RegExp(`/status/${id}(?!\\d)`).test(og('url') ?? '')) return null;

	const image = og('image');
	const avatar = image?.startsWith('https://pbs.twimg.com/profile_images/') ? image : null;
	return {
		...buildSummary({ name: null, text: og('description'), avatar, media: [], sensitive: false }),
		title,
	};
}

export async function summarize(url: URL, opts?: GeneralScrapingOptions): Promise<Summary | null> {
	const m = STATUS_RE.exec(url.pathname);
	if (!m) return null;
	const [, user, id] = m;

	const attemptOpts: GeneralScrapingOptions = {
		...opts,
		responseTimeout: Math.min(opts?.responseTimeout ?? ATTEMPT_TIMEOUT_MS, ATTEMPT_TIMEOUT_MS),
		operationTimeout: Math.min(opts?.operationTimeout ?? ATTEMPT_TIMEOUT_MS, ATTEMPT_TIMEOUT_MS),
	};

	const apis = [
		{ endpoint: `https://api.fxtwitter.com/status/${id}`, parse: parseFx },
		{ endpoint: `https://api.vxtwitter.com/i/status/${id}`, parse: parseVx },
	];
	for (const { endpoint, parse } of apis) {
		try {
			const post = parse(id, await getJson(endpoint, undefined, attemptOpts));
			if (post != null) return buildSummary(post);
		} catch {
			// 停止・rate limit・「投稿なし」の HTML 応答など。次の経路を試す
		}
	}

	// 最後の経路の例外は握りつぶさない。X 本体は存在しない投稿に 404 を返すので、エラー分類が正しくなる
	const { $ } = await scpaping(`https://x.com/${user}/status/${id}`, {
		...attemptOpts,
		pinnedUserAgent: 'Twitterbot/1.0',
		// UA で決まる応答なので他の取得経路は試さず、経路学習キャッシュにも記録しない
		proxyFallback: undefined,
		curlCffiFallback: undefined,
		_cacheRecording: undefined,
	});
	return parseXPage(id, $);
}
