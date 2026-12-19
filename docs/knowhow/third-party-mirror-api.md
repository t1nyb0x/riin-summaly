# 第三者のミラー API を使うときの確認点

> 本家サイトから取れなくなり、第三者が公開する変換 API (FxTwitter / vxTwitter 等) に頼るときの設計メモ。phase20.6 の twitter プラグインで整理した。

## 確認点

1. **「見つからない」が 200 の HTML で返ることがある**。fx は ID によって 404 の JSON か 200 の HTML、vx は 200 の HTML か Cloudflare の 403 を返した。ステータスコードだけで判断せず、`getJson` の `typeFilter` (JSON 以外を拒否) に任せる。
2. **返ってきた ID を要求と照合する**。200 で別の内容が返ると、エラーにならず誤ったカードが出る (shazam の固定ページと同じ型)。
3. **最後の経路は本家にし、そのエラーを投げる**。「存在しない」を正しく答えられるのは本家なので、404 として分類できる。
4. **センシティブか判定できない経路では画像を出さない**。`sensitive: false` のまま画像を返すと、伏せるべき画像が表示される。
5. **直列に試すなら 1 経路の待ち時間を短くする**。`getJson` のデフォルト (応答 20 秒 / 全体 60 秒) のままでは、停止中の API を待つ間に呼出側がタイムアウトする。
6. **何が第三者に渡るかを文書に書く**。閲覧対象の ID とサーバの IP が渡る。避ける方法 (`allowedPlugins` からの除外) も並べて書く。

## 着手前の調査

本家を諦める前に、SNS bot の UA (`Twitterbot/1.0` / `facebookexternalhit/1.1` / `Discordbot/2.0`) を比べる。X は `SummalyBot` には OGP を返さなかったが、`Twitterbot` には本文と画像 1 枚を返した。

## 参照

- [src/plugins/twitter.ts](../../src/plugins/twitter.ts)
- [docs/plans/phase20.6-twitter-fx-vx.md](../plans/phase20.6-twitter-fx-vx.md)
