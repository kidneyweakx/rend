# rend（軟）

> 「Threads 太脆容易碎，來 rend 這裡軟爛一下。」

Threads 的反面。一個刻意做得很難吵架的社群 App：

- **沒有讚，沒有轉發。** 只有 🧋 喝一口、🫠 融化了、☁️ 飄過。
- **字詞降溫器。** 偵測到政治戰、男女戰、情緒勒索、密集驚嘆號的貼文，會在存下來之前被改寫，而且在 feed 裡真的會變淡、變小。
- **「算了啦」按鈕。** 火藥味太重的草稿**沒有發布按鈕** — 底下只有一顆大大的「算了啦」，按下去會跳煙火跟你說恭喜節省了 20 分鐘的人生。
- **宵夜模式。** 台北時間 23:00–04:00，全站只剩食物，嚴肅話題明天再說。
- **防捲機制。** 連續滑 15 分鐘，畫面變成滿版水豚：「你已經看夠多和平訊息了，現在去喝杯水或伸展一下。」
- **推薦不看互動數。** 排序只有「軟度」和「新鮮度」，加上分類與作者輪替。會用互動排序的 feed 最後都會學會獎勵最會激怒人的東西。
- **話題不是熱門榜。** 有 `#標籤`，但目錄叫「最軟的話題」，按平靜程度排 —— 越吵的話題排越後面。標籤本身也要過降溫器，而且零容忍：`#認知作戰` 根本建不起來。
- **聯邦宇宙。** rend 是一個 ActivityPub 伺服器。Mastodon、有開聯邦的 Threads 都可以直接追蹤你；cron 也會從設定好的 hashtag 拉公開貼文進來，所以新站台第一天就有東西可以滑。

產品構想在 [`spec.md`](./spec.md)，工程規則在 [`CLAUDE.md`](./CLAUDE.md)。

## 這個 repo 裡有什麼

| Package | 是什麼 |
|---------|--------|
| `apps/mobile` | Expo Router App（SDK 57 / RN 0.86），MMKV 本地儲存 |
| `apps/api` | Cloudflare Worker：Hono + valibot + R2 |
| `packages/core` | 共用 domain：降溫器、吵架偵測、宵夜時間、防捲計時、valibot schema |
| `apps/web`、`apps/docs`、`packages/ui` | create-turbo 留下來的 Next.js 樣板，還沒開始動 |

`packages/core` 是重點：**降溫邏輯只有一份**。手機端在你打字時跑它做即時預覽，API 在存檔前跑同一個函式 — 所以預覽看到什麼，發出去就是什麼，而改過的 client 也繞不過檢查。

## 跑起來

```bash
bun install
```

### API

```bash
cd apps/api
cp .dev.vars.example .dev.vars     # 填一個隨便的 SESSION_SECRET
bun run dev                        # wrangler dev → http://localhost:8787
bun run seed                       # （選用）灌一些本機貼文，dev 專用
```

部署前：

```bash
bunx wrangler r2 bucket create rend
bunx wrangler secret put SESSION_SECRET
bunx wrangler deploy
```

### App

MMKV 是 Nitro module，**Expo Go 跑不起來**，需要 native build：

```bash
cd apps/mobile
cp .env.example .env.local         # EXPO_PUBLIC_API_URL；實機要填電腦的 LAN IP
bun run ios                        # 或 bun run android
```

### 全部

```bash
bun run check-types
bun run test
```

## API

| Method | Path | 做什麼 |
|--------|------|--------|
| `POST` | `/v1/session` | 建立匿名帳號，回 `{ userId, handle, token }` |
| `GET` | `/v1/session` | 我是誰 |
| `GET` | `/v1/feed?cursor=&limit=&exclude=` | 推薦過的一頁，附目前模式（`normal` / `night_snack`） |
| `POST` | `/v1/posts` | 發文。伺服器端降溫；太熱的回 `422 too_hot` |
| `GET` | `/v1/posts/:id` | 單篇 |
| `DELETE` | `/v1/posts/:id` | 刪自己的 |
| `PUT` | `/v1/posts/:id/reaction` | `{ kind: 'sip' \| 'melt' \| 'drift' \| null }` |
| `PUT` | `/v1/posts/:id/reaction` | `{ kind: 'sip' \| 'melt' \| 'drift' \| null }` |
| `GET` | `/v1/topics` | 話題目錄，按軟度排 |
| `GET` | `/v1/topics/:topic` | 單一話題的貼文 |
| `GET` | `/v1/search?q=` | 找貼文和話題 |
| `POST` | `/v1/soften` | 預覽伺服器會存成什麼樣 |

驗證用 `Authorization: Bearer <token>`。Token 是 HMAC 簽的 user id，帳號就是裝置 — 沒有 email、沒有密碼、沒有找回。

搜尋會誠實回報範圍：話題搜尋是完整的（一次 `list`），貼文搜尋只掃最近 150 則（比對文字要開物件），回應帶 `scanned` 和 `scanTruncated`，畫面照實顯示「只找了最近 N 則」。

### R2 裡長什麼樣

```
posts/<postId>.json          貼文本體；ranking 用的欄位放在 customMetadata
reactions/<postId>/<userId>  零 byte 物件，kind 放在 customMetadata
users/<userId>.json          帳號
```

`postId` 開頭是反轉過的 timestamp，所以 `list({ prefix: 'posts/' })` 依字典序回來就是由新到舊 —— **key 本身就是索引**，沒有另一份需要維持一致性的索引物件。反應是一個使用者一個 key，所以不會有計數器 race，重複按也不會重複計。

## Gemini Flash

降溫預設走 `packages/core` 裡的規則引擎：確定性、離線可跑、手機和伺服器結果一致。

`apps/api/src/ai/softener.ts` 是接口。設好 `AI_GATEWAY_BASE_URL`（Cloudflare AI Gateway 的 google-ai-studio endpoint）、`GEMINI_API_KEY`、`GEMINI_MODEL` 三個之後，降溫就換成 Gemini Flash 改寫。

不管走哪一條：

1. 模型只產出文字。熱度分數、改動清單、engine 標籤都是我們自己算的。
2. 空的、超長、或比規則版還熱的改寫會被丟掉，退回規則版。
3. `softenedBy` 誠實標示實際用了哪一個 —— regex 改的字不會掛 AI 標籤。
