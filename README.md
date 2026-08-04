# xrend（軟）

> 「Threads 太脆容易碎，來 xrend 這裡軟爛一下。」

Threads 的反面。一個刻意做得很難吵架的社群 App：

- **沒有讚，沒有轉發。** 只有 🧋 喝一口、🫠 融化了、☁️ 飄過。
- **字詞降溫器。** 偵測到政治戰、男女戰、情緒勒索、密集驚嘆號的貼文，會在存下來之前被改寫，而且在 feed 裡真的會變淡、變小。
- **「算了啦」按鈕。** 火藥味太重的草稿**沒有發布按鈕** — 底下只有一顆大大的「算了啦」，按下去會跳煙火跟你說恭喜節省了 20 分鐘的人生。
- **宵夜模式。** 台北時間 23:00–04:00，全站只剩食物，嚴肅話題明天再說。
- **防捲機制。** 連續滑 15 分鐘，畫面變成滿版水豚：「你已經看夠多和平訊息了，現在去喝杯水或伸展一下。」
- **推薦不看互動數。** 排序只有「軟度」和「新鮮度」，加上分類與作者輪替。會用互動排序的 feed 最後都會學會獎勵最會激怒人的東西。
- **話題不是熱門榜。** 有 `#標籤`，但目錄叫「最軟的話題」，按平靜程度排 —— 越吵的話題排越後面。標籤本身也要過降溫器，而且零容忍：`#認知作戰` 根本建不起來。
- **聯邦宇宙。** xrend 是一個 ActivityPub 伺服器。Mastodon、有開聯邦的 Threads 都可以直接追蹤你；cron 也會從設定好的 hashtag 拉公開貼文進來，所以新站台第一天就有東西可以滑。

產品構想在 [`spec.md`](./spec.md)，工程規則在 [`CLAUDE.md`](./CLAUDE.md)。

## 這個 repo 裡有什麼

| Package | 是什麼 |
|---------|--------|
| `apps/mobile` | Expo Router App（SDK 57 / RN 0.86），MMKV 本地儲存 |
| `apps/api` | Cloudflare Worker：Hono + valibot + D1（索引）+ R2（內容） |
| `packages/core` | 共用 domain：降溫器、吵架偵測、宵夜時間、防捲計時、valibot schema |

就這三個，沒有別的。bun workspaces 直接跑，沒有 build orchestrator，`tsconfig.base.json` 是根目錄唯一一份 tsc 設定。

`packages/core` 是重點，也是唯一一個內部依賴：**降溫邏輯只有一份**。手機端在你打字時跑它做即時預覽，API 在存檔前跑同一個函式 — 所以預覽看到什麼，發出去就是什麼，而改過的 client 也繞不過檢查。

## 跑起來

```bash
bun install
```

### API

```bash
cd apps/api
cp .dev.vars.example .dev.vars     # 已經帶了一組可用的 fediverse 來源
bun run dev                        # wrangler dev → http://localhost:8787
bun run ingest                     # 立刻從 fediverse 拉一輪，不用等 cron
```

**初期的貼文從 fediverse 來。** `.dev.vars.example` 已經設好八個 hashtag 來源、涵蓋四個分類，`bun run ingest` 跑一次大概進來一百多篇真實貼文，之後 cron 每 15 分鐘補一輪。這比灌假資料好：內容是真的，作者是真的，卡片上有來源站台和原文連結。

想要幾篇中文的本機貼文來測降溫器的話：

```bash
DEV_AUTH_SECRET=local-dev-only bun run seed
```

部署前：

```bash
bunx wrangler r2 bucket create xrend
bunx wrangler d1 create xrend
bunx wrangler d1 migrations apply xrend --remote
bunx wrangler secret put SESSION_SECRET
bun run deploy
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
| `POST` | `/v1/auth/passkey/register/options` | 開始建 passkey（帶 token 就是加到現有帳號） |
| `POST` | `/v1/auth/passkey/register/verify` | 驗證並建立帳號，回 session |
| `POST` | `/v1/auth/passkey/login/options` | 登入 challenge（不需要帳號名稱） |
| `POST` | `/v1/auth/passkey/login/verify` | 驗證並回 session |
| `POST` | `/v1/auth/apple` | Sign in with Apple |
| `GET` | `/v1/auth/credentials` | 這個帳號有哪些登入方式 |
| `DELETE` | `/v1/auth/credentials/:id` | 移除一組（剩最後一組會拒絕） |
| `DELETE` | `/v1/account` | 刪除帳號與所有相關資料 |
| `GET` | `/v1/session` | 我是誰 |
| `GET` | `/.well-known/apple-app-site-association` | passkey 綁定（iOS） |
| `GET` | `/.well-known/assetlinks.json` | passkey 綁定（Android） |
| `GET` | `/v1/feed?cursor=&limit=&exclude=` | 推薦過的一頁，附目前模式（`normal` / `night_snack`） |
| `POST` | `/v1/posts` | 發文。伺服器端降溫；太熱的回 `422 too_hot` |
| `GET` | `/v1/posts/:id` | 單篇 |
| `DELETE` | `/v1/posts/:id` | 刪自己的 |
| `PUT` | `/v1/posts/:id/reaction` | `{ kind: 'sip' \| 'melt' \| 'drift' \| null }` |
| `GET` | `/v1/topics` | 話題目錄，按軟度排 |
| `GET` | `/v1/topics/:topic` | 單一話題的貼文 |
| `GET` | `/v1/search?q=` | 找貼文和話題 |
| `POST` | `/v1/soften` | 預覽伺服器會存成什麼樣 |

驗證用 `Authorization: Bearer <token>`。Token 是 HMAC 簽的 user id。

**沒有密碼、沒有 email。** 帳號靠 passkey（discoverable credential，登入畫面連帳號輸入框都沒有）或 Sign in with Apple。一個帳號可以有多組憑證，剩最後一組時拒絕移除。帳號依然是匿名的 —— handle 是從隨機 id 推出來的，Apple 的 `sub` 是不透明且每個 app 不同，我們不要 email scope。加這些只是為了手機掉了還救得回來。

要跑起來需要：

1. `app.json` 的 `ios.associatedDomains` 要跟部署網域一致（目前是 `webcredentials:xrend.app`）
2. 那個網域用真 HTTPS 提供 `/.well-known/apple-app-site-association`，裡面有 `webcredentials` 區塊
3. API 的 `WEBAUTHN_RP_ID` 設同一個網域，`APPLE_AUDIENCES` 設 bundle id

本機開發沒有 authenticator，所以 `.dev.vars` 裡設 `DEV_AUTH_SECRET` 會開啟 `POST /v1/auth/dev`。**production 不要設** —— 那等於一個密碼。

搜尋會誠實回報範圍：話題搜尋是完整的，貼文搜尋用 D1 `LIKE` 掃完整個熱窗且不讀 R2；回應帶 `coveredSince`，畫面照實顯示「找了某日期之後的貼文」。熱窗外的內文仍在 R2，但不在搜尋範圍內。

### 儲存怎麼分

```
D1                           users、posts 索引／熱窗、reactions、topics、reports、
                             blocks、sources、followers、linked accounts／OAuth
R2 posts/<postId>.json       貼文內文的永久真相
R2 auth/*                    passkey、Apple link、一次性 WebAuthn challenge
R2 fediverse/keys/*          ActivityPub 私鑰
R2 fediverse/{objects,urls}  ingest 去重 marker
```

會被查詢、計數、排序或過濾的資料都在 D1；R2 只留整份按 exact key 讀回的物件。`posts.text`／`original_text` 在 D1 是有界熱窗，過期後才從 R2 回讀。反應以 `(post_id, user_id)` 為主鍵並即時計數，所以重複按不會重複計，也沒有會漂移的計數器。

## Gemini Flash

降溫預設走 `packages/core` 裡的規則引擎：確定性、離線可跑、手機和伺服器結果一致。

`apps/api/src/ai/softener.ts` 是接口。設好 `AI_GATEWAY_BASE_URL`（Cloudflare AI Gateway 的 google-ai-studio endpoint）、`GEMINI_API_KEY`、`GEMINI_MODEL` 三個之後，降溫就換成 Gemini Flash 改寫。

不管走哪一條：

1. 模型只產出文字。熱度分數、改動清單、engine 標籤都是我們自己算的。
2. 空的、超長、或比規則版還熱的改寫會被丟掉，退回規則版。
3. `softenedBy` 誠實標示實際用了哪一個 —— regex 改的字不會掛 AI 標籤。
