# phase20.6: twitter (X) プラグインの取得元を fx / vx に切り替える

> 状態: **完了 (2026-12-19)**。本番サーバからの疎通確認とデプロイは運用者側

## 背景

X の投稿プレビューが取れなくなった。2026-12-19 に手元の回線から調べた結果は次のとおり。

| 取得元 | 結果 | 取れる情報 |
|---|---|---|
| `cdn.syndication.twimg.com` (現行) | 正規トークン + Referer 付きで 4 投稿 x 2 UA すべて **403** | なし |
| `api.fxtwitter.com/status/<id>` | 200 JSON (未キャッシュ時 約 2.3 秒) | 本文、全画像、動画サムネ、センシティブ判定 |
| `api.vxtwitter.com/i/status/<id>` | 200 JSON | 同上 |
| `x.com` を `Twitterbot/1.0` で取得 | 200 HTML。存在しない投稿は 404 | 本文、画像 1 枚。センシティブ判定は確認できず |

オーナー決定: **fx → vx → X 本体** の順に試す。syndication 経路は `calcToken` ごと **削除** する。

了承しておく点: 表示された投稿の ID とサーバの IP が第三者 (fx / vx) に渡る。ドキュメントに明記し、避けたい運用者には `allowedPlugins` からの除外を案内する。

## 実装 (`src/plugins/twitter.ts`)

`test()` と URL の対象範囲、`title` / `icon` / `sitename` / `player: null` の形は変えない。

1. **共通の中間型** `Post { name, text, avatar, media: { kind: 'photo' | 'video', image }[], sensitive }` と、`buildSummary(post)` を作る。
   - description: 既存の `clip()` (`src/utils/clip.ts`) で 300 字に切る。fx は長文投稿を全文で返しうるため
   - thumbnail: 動画のサムネ → 先頭の画像 → アバター (現行の優先順位のまま)
   - medias: 画像のみ全件
2. **純関数のパーサ** を export する。外部 JSON なので型ガードし、形が不正、または**返ってきた投稿 ID が要求と違う**ときは `null` を返す。
   - `parseFx(id, json)`: `tweet.{id,text,author.name,author.avatar_url,media.all[],possibly_sensitive}`。画像 URL の `?name=orig` は外す (原寸の配信を避け、現行と同じ URL にする)
   - `parseVx(id, json)`: `{tweetID,text,user_name,user_profile_image_url,media_extended[],possibly_sensitive}`
   - アバターの `_normal` / `_200x200` を外して原寸にする
3. **X 本体** `fetchFromX(url, opts)`: `scpaping()` に `pinnedUserAgent: 'Twitterbot/1.0'` を渡し、`og:title` / `og:description` / `og:image` を読む。`spotify.ts` の `fetchArtist` と同じく `proxyFallback` / `curlCffiFallback` / `_cacheRecording` は `undefined` にする。
   - センシティブか分からないため、**投稿画像は出さない**。`og:image` は `pbs.twimg.com/profile_images/` (アバター) のときだけ使う
   - URL は `https://x.com/i/status/<id>` ではなく元のユーザー名付きパスを使う (実測済みの形)。クエリは落とす
4. **`summarize()`**: 順番に試し、throw または `null` なら次へ進む。`null` や例外を最後まで引きずらず、全滅時は最後の X 本体のエラーを投げる。削除済み投稿が 404 として `categorizeError` に正しく分類される。
   - fx / vx は「投稿なし」を 200 の HTML で返すことがあるが、`getJson` の `typeFilter` が弾くので次へ進む
   - 1 経路あたり `responseTimeout` / `operationTimeout` の上限は 5 秒 (`opts` の値がより短ければそちら)。最悪でも合計約 15 秒

## テスト (先に書く)

`test/index.test.ts` の twitter の describe を、新規 `test/plugin-twitter.test.ts` に移して書き直す。

- パーサ: 実レスポンスを縮めたフィクスチャで、テキストのみ / 複数画像 / 動画 / センシティブ / 欠損フィールド / 不正 JSON / ID 不一致
- 経路 (`vi.mock('@/utils/got.js')`): fx 成功時に vx を呼ばない / fx 失敗で vx / 両方失敗で X 本体 / 全滅で最後のエラー / X 本体経路で投稿画像を出さない

## ドキュメント

- `README.md` (47, 73, 125, 152 行付近)、`docs/Plugins.md` の twitter 節、`dev/sample-urls.ts`、`CHANGELOG.md` の unreleased: 取得元と、第三者に投稿 ID が渡ることを書く
- `docs/plans/phase20.6-twitter-fx-vx.md` を本計画から作り、`TODO.md` に登録する。`phase6.1` の計画には後継へのリンクを足す
- `docs/knowhow/`: 「第三者ミラー API を使うときの確認点 (200 の HTML エラー、ID 照合、センシティブ不明時の画像抑制)」を追記する
- config の example 2 つは `twitter` が登録済みなので変更しない

## 検証

1. `pnpm test` (環境変数なし)、`pnpm typecheck`、`pnpm eslint`、`pnpm build`
2. `pnpm dev` で、テキスト (`x.com/jack/status/20`)、画像 (`elonmusk/status/1349129669258448897`)、動画 (`XDevelopers/status/1460323737035677698`)、存在しない ID を確認する
3. `addf-code-review-agent` でレビューし、指摘に対応する
4. **本番で未確認の点**: fx / vx は Cloudflare 配下で、vx は手元でも一部の URL に 403 を返した。デプロイ前に本番サーバから次を実行し、200 の JSON が返ることを確かめる (運用者側の作業)
   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' -A 'Mozilla/5.0 (compatible; SummalyBot/5.3.0; +https://github.com/fruitriin/riin-summaly)' https://api.fxtwitter.com/status/20
   ```

コミットは作業ブランチを切ってから、オーナーの指示があったときに行う。
