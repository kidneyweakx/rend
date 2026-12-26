> [!IMPORTANT]
> **xrend 已停止營運（EOL，2026-12-27）。** 伺服器（Cloudflare Worker、D1、R2）和 App build 都已下架，`xrend.app` 不再提供服務，下面指向它的連結都已失效。這個 repo 以唯讀封存的形式公開，只供參考，不再維護、不收 issue 或 PR。
>
> **xrend has reached end of life (2026-12-27).** The servers and app builds are gone and `xrend.app` is offline. This repository is archived read-only for reference.

<div align="center">

<img src="docs/assets/banner.png" alt="xrend（軟）— 為聯邦宇宙而生的瀏覽器" width="960" />

<h3>為聯邦宇宙而生的瀏覽器。<br/>Threads 太脆容易碎，來 xrend 這裡軟爛一下。</h3>

<p>
  <a href="https://xrend.app"><b>xrend.app</b></a> ·
  <a href="https://xrend.app/#tour">完整介面</a> ·
  <a href="https://xrend.app/developers">公開 API</a> ·
  <a href="./spec.md">產品構想</a> ·
  <a href="./CLAUDE.md">工程規則</a>
</p>

<p>
  <img alt="iOS" src="https://img.shields.io/badge/iOS-first-3A2E26?style=flat-square&logo=apple&logoColor=white" />
  <img alt="ActivityPub" src="https://img.shields.io/badge/ActivityPub-Fediverse-C89F7B?style=flat-square&logo=activitypub&logoColor=white" />
  <img alt="Mastodon" src="https://img.shields.io/badge/reads-Mastodon%20%C2%B7%20Misskey%20%C2%B7%20matters.town-8FB3D9?style=flat-square&logo=mastodon&logoColor=white" />
  <br/>
  <img alt="Expo SDK 57" src="https://img.shields.io/badge/Expo-SDK%2057-000020?style=flat-square&logo=expo&logoColor=white" />
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20D1%20%C2%B7%20R2-F38020?style=flat-square&logo=cloudflare&logoColor=white" />
  <img alt="Hono" src="https://img.shields.io/badge/API-Hono-E36002?style=flat-square&logo=hono&logoColor=white" />
  <img alt="SvelteKit" src="https://img.shields.io/badge/site-SvelteKit%20%C2%B7%200%20JS-FF3E00?style=flat-square&logo=svelte&logoColor=white" />
  <img alt="Bun" src="https://img.shields.io/badge/runtime-Bun-14151A?style=flat-square&logo=bun&logoColor=white" />
</p>

</div>

xrend（中文名「軟」）是一個**為聯邦宇宙而生的瀏覽器**，也是一個台灣做的反炎上社群 App。它從 Mastodon、Misskey、matters.town 這些 ActivityPub 站台讀你挑的標籤和帳號，**先過一道降溫器再端給你**：太吵的不收，收進來的一定連回原文。它刻意拿掉讚、轉發和排行榜，吵架味太重的草稿沒有發布按鈕，晚上 11 點之後只准聊食物，滑太久會有一隻水豚叫你去喝水。

> [!NOTE]
> xrend 目前只有 iOS。App、API、網站都在這個 repo 裡；網站 [xrend.app](https://xrend.app) 跟 API 是同一個 Cloudflare Worker。

---

## 🌐 為聯邦宇宙而生

聯邦宇宙很大、很分散，而且誰都能開一台伺服器。xrend 的工作是當那一層軟軟的玻璃：你挑想看的站台和帳號，它去讀、去過濾、去降溫，再把原文的路留給你。

**一個來源怎麼變成你 feed 裡的貼文：**

1. **挑一個來源** —— 一個站台上的**標籤**（`klog.tw` 的 `#貓`），或一個**帳號**（`@hi176@matters.town`）。不知道從哪開始，可以翻站台目錄（代理 FediDB，照他們的順序，不重排）。
2. **先看讀不讀得到** —— 沒探測過就不給訂。`POST /v1/sources/probe` 會真的去問那台伺服器一次，照實回報 `readable`、`problem`、跑什麼軟體、這次有幾則能收。
3. **自己決定分類** —— 系統不猜。同一個來源由第一個訂的人宣告，後來的人沿用。
4. **過降溫器，才進來** —— 跟本地貼文同一個降溫器。太吵的**直接不收**，不是降溫之後轉貼。

| 站台軟體 | 訂標籤 | 訂帳號 | 實測備註 |
|---|:---:|:---:|---|
| Mastodon | ✅ | ✅ | 有些站關掉未登入讀取（例如 `g0v.social` 的標籤永遠是 `auth_required`），改用帳號 |
| Misskey | — | ✅ | 沒有 Mastodon 的標籤 API |
| matters.town | — | ✅ | ActivityPub gateway，只能讀不能寫 |

<details>
<summary><b>讀進來的規則，比自己發文更嚴</b></summary>

- 只收 calm 和 warm，warm 走跟本地貼文一樣的降溫器；hot 直接不收。
- **原文一定留著，卡片一定連回原站正本。** 改寫別人的話再把原句藏起來，等於替人捏造發言。
- 只收公開、非敏感、非轉推。有內容警告（CW）的直接跳過 —— xrend 沒有地方放警告，拿掉警告再貼是無視作者。
- 圖片是參照不是副本：hotlink 來源站台的 `preview_url`，作者刪圖就真的不見。只收 `https:` 點陣圖，SVG、gifv 一律拒絕。
- 作者在原站刪文，收到 `Delete` 就真的刪掉。
- **tag 是一個房間，actor 是一個人。** 標籤讀不到不會偷偷換成讀帳號。
- Matters 同一篇會有 `Article` 和給 Threads 的 companion `Note`，`dedupeByUrl` 挑 `Article`。

</details>

<details>
<summary><b>寫出去：連結 Mastodon、ActivityPub 伺服器</b></summary>

- **連結帳號** —— 發文時可以順便發到你的 Mastodon。scope 只要 `write:statuses`，授權走系統瀏覽器（`openAuthSessionAsync`）不是 WebView，送出去的是降溫後的版本，每則各自決定、預設關。
- **xrend 本身是 ActivityPub 伺服器** —— WebFinger、Person actor、inbox／outbox、HTTP Signature 都寫好了。`FEDIVERSE_DOMAIN` 沒設就整組 404；正式站目前尚未開啟對外聯邦。
- 預設來源刻意挑食物、貓、日常，**不挑 `#台灣`** —— 那個標籤在這些站上幾乎全是政治的架，降溫器不是拿來洗一個本來就不該訂的來源的。

</details>

> [!IMPORTANT]
> 降溫器目前**只懂中文**（手工詞表）。英文、日文的聯邦貼文幾乎不會被降溫 —— 它偵測不到的東西，不會假裝偵測到。

## ✨ 特色

- 🧊 **字詞降溫器** —— 偵測政治戰、男女戰、情緒勒索、攻擊性用詞、密集驚嘆號，在存下來之前改寫；還是有點刺的貼文在 feed 裡真的會變淡、變小（`visualDamping()`）。卡片標示是「規則降溫」還是「AI 降溫」，原文長按就看得到。
- 🙅 **「算了啦」** —— 火藥味太重的草稿**沒有發布按鈕**。不是確認對話框，是那顆按鈕不存在。伺服器也回 `422 too_hot`，改過的 client 繞不過去。
- 🍢 **宵夜模式** —— 台北時間 23:00–04:00 全站只剩食物。伺服器說了算，手機時鐘沒有投票權。
- 🦫 **防捲水豚** —— 連續滑 15 分鐘（水豚指數 1／5／15／30），一隻泡溫泉的水豚蓋住畫面一分鐘。沒有「關掉」。
- 🧋 **杯子** —— 用手搖飲配方調你自己的 feed：甜度（推薦多主動）、冰量（篇幅）、最多五顆加料。最多兩杯，排序、ONNX 語意向量全在手機上跑，配方不上傳。
- 🚫 **推薦不看互動數** —— 沒有讚、沒有轉發、沒有排行榜。反應只有 🧋 喝一口、🫠 融化了、☁️ 飄過，而且不參與排序。
- 🏷️ **話題不是熱門榜** —— 目錄叫「最軟的話題」，按平靜程度排。標籤本身也要過降溫器，零容忍。
- 🔐 **沒有 email、沒有密碼** —— Passkey 或 Sign in with Apple；handle 從隨機 id 推出來。訪客模式可以先看。
- 🔴 **暴力模式** —— 唯一一個把規則關掉一半的開關：只改變**你讀得到什麼**（沒降溫的聯邦貼文），整個 App 變紅提醒你。「算了啦」、宵夜、水豚一條都不鬆。

## 📱 介面

四種主題色（奶茶、雲朵、抹茶、芋頭），淺色和深色都是真的實作。下面是 [xrend.app](https://xrend.app/#tour) 上用 App 自己的 design token 畫出來的示意畫面；降溫的句子由 `@repo/core` 在建置時實際算出。

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ui-tour-dark.png" />
  <img src="docs/assets/ui-tour-light.png" alt="xrend 的九個畫面：首頁、發文、杯子、找找看、加一個來源、設定、宵夜模式、暴力模式、水豚" width="960" />
</picture>
</div>

## 📦 這個 repo 裡有什麼

| Package | 是什麼 |
|---------|--------|
| [`apps/mobile`](apps/mobile) | Expo Router App（SDK 57 / RN 0.86）。MMKV、expo-sqlite、onnxruntime-react-native —— 都是原生模組，**Expo Go 跑不起來** |
| [`apps/api`](apps/api) | Cloudflare Worker：Hono + valibot + **D1（索引）+ R2（內容）**，含 ActivityPub、聯邦 ingest cron、外部帳號 OAuth |
| [`apps/web`](apps/web) | SvelteKit，`adapter-static`、全預先渲染、**零 client JS**。落地頁、開發者頁、隱私、條款、支援；由同一個 Worker 當靜態資源提供 |
| [`packages/core`](packages/core) | 共用 domain：降溫器、吵架偵測、宵夜時間、防捲計時、杯子、valibot schema |

`packages/core` 是重點：**降溫邏輯只有一份**。手機端在你打字時跑它做即時預覽，API 在存檔前跑同一個函式，網站在建置時也用它算出示意畫面裡的句子 —— 所以預覽看到什麼，發出去就是什麼。

## 🚀 跑起來

```bash
bun install
bun run check-types && bun run test
```

<details open>
<summary><b>API（Cloudflare Worker）</b></summary>

```bash
cd apps/api
cp .dev.vars.example .dev.vars     # 已經帶了一組可用的 fediverse 來源
bun run dev                        # wrangler dev → http://localhost:8787
bun run ingest                     # 立刻從 fediverse 拉一輪，不用等 cron
```

**初期的貼文從 fediverse 來。** `bun run ingest` 跑一次大概進來一百多篇真實貼文，之後 cron 每 15 分鐘補一輪。這比灌假資料好：內容是真的，作者是真的，卡片上有來源站台和原文連結。想要幾篇中文的本機貼文來測降溫器：

```bash
DEV_AUTH_SECRET=local-dev-only bun run seed
```

部署（會先建 `apps/web` 再 `wrangler deploy`）：

```bash
bunx wrangler r2 bucket create xrend
bunx wrangler d1 create xrend
bunx wrangler d1 migrations apply xrend --remote
bunx wrangler secret put SESSION_SECRET
bun run deploy
```

</details>

<details>
<summary><b>App（需要 native build）</b></summary>

```bash
cd apps/mobile
cp .env.example .env.local         # EXPO_PUBLIC_API_URL；實機要填電腦的 LAN IP
bun run ios
```

| Script | 跑在哪 | 用途 |
|---|---|---|
| `build:ios:sim` | 本機 | 模擬器 build，不用簽章 |
| `build:ios:local` | 本機 | 產出可上傳的 `.ipa` |
| `build:ios:prod` | EAS 雲端 | 正式 build |
| `submit:ios` | — | 送到 App Store Connect |

</details>

<details>
<summary><b>網站（SvelteKit）</b></summary>

```bash
cd apps/web
bun run dev        # vite dev
bun run build      # → build/，由 apps/api 的 Worker 當 assets 提供
```

網站不是獨立的 Pages 部署：`xrend.app` 是**同一個 Worker**，`/v1/*`、`/.well-known/*`、`/ap/*` 先走 Hono，其他交給 `apps/web/build`。理由在 [`CLAUDE.md`](CLAUDE.md)〈網站與 Worker 共用一個網域〉。

</details>

## 🤖 給搜尋引擎與 AI 代理（GEO／AEO）

網站照 Cloudflare [Agent Readiness](https://blog.cloudflare.com/aeo/) 的清單做，而且全部是預先渲染的靜態檔：

| 入口 | 內容 |
|---|---|
| [`/llms.txt`](https://xrend.app/llms.txt)、[`/llms-full.txt`](https://xrend.app/llms-full.txt) | 給語言模型的索引與全文 |
| [`/index.md`](https://xrend.app/index.md)、[`/developers.md`](https://xrend.app/developers.md) | 每一頁的 Markdown 版本；HTML `<link rel="alternate">` 與 `Link` header 都指過去 |
| [`/.well-known/api-catalog`](https://xrend.app/.well-known/api-catalog) | RFC 9727 linkset，指向公開 API 文件 |
| [`/robots.txt`](https://xrend.app/robots.txt) | `Content-Signal: search=yes, ai-input=yes, ai-train=no`；`/v1/`、`/ap/` 不開放爬取 |
| [`/sitemap.xml`](https://xrend.app/sitemap.xml) | 每頁自己的 `lastmod` |
| JSON-LD | `MobileApplication`、`WebSite`、`FAQPage` |

落地頁的文字只寫一次（`apps/web/src/lib/content.ts`），HTML、Markdown、llms.txt、FAQ 結構化資料都從那裡產生；數字（宵夜時間、水豚分鐘數、杯數、字數上限）直接 import 自 `@repo/core`，改常數就會改文案，不會變成一句過期的謊。

## 🔌 API

驗證用 `Authorization: Bearer <token>`。Token 是 `<userId>.<epoch>.<HMAC>`，`POST /v1/session/revoke` 會讓所有舊 token 一次失效。不需要帳號的讀取路由列在 [xrend.app/developers](https://xrend.app/developers)。

<details>
<summary><b>完整路由表</b></summary>

| Method | Path | 做什麼 |
|--------|------|--------|
| `POST` | `/v1/auth/passkey/register/options` · `/verify` | 建 passkey（帶 token 就是加到現有帳號） |
| `POST` | `/v1/auth/passkey/login/options` · `/verify` | 登入（不需要帳號名稱） |
| `POST` | `/v1/auth/apple` | Sign in with Apple（一定檢查 `aud`） |
| `GET` `PATCH` `DELETE` | `/v1/auth/credentials[/:id]` | 列出、改名、移除登入方式（剩最後一組拒絕） |
| `GET` `POST` | `/v1/session` · `/v1/session/revoke` | 我是誰、登出其他裝置 |
| `DELETE` | `/v1/account` | 刪除帳號與所有相關資料 |
| `PUT` | `/v1/account/violent-mode` | 暴力模式 |
| `POST` | `/v1/feed/candidates` | 給裝置端排序的候選（following／channels／explore），附供應理由 |
| `GET` | `/v1/feed` | `410 gone` —— 伺服器不排序了，排序在手機上 |
| `POST` | `/v1/posts` | 發文。伺服器端降溫；太熱的回 `422 too_hot` |
| `GET` | `/v1/posts/mine` | 我的貼文，含被檢舉隱藏的 |
| `GET` `DELETE` | `/v1/posts/:id` | 單篇、刪自己的 |
| `PUT` | `/v1/posts/:id/reaction` | `{ kind: 'sip' \| 'melt' \| 'drift' \| null }` |
| `GET` | `/v1/topics` · `/v1/topics/:topic` | 話題目錄（按軟度排）、單一話題（新到舊，不排序） |
| `GET` | `/v1/search?q=` | 找貼文和話題，回 `coveredSince` |
| `POST` | `/v1/soften` | 預覽伺服器會存成什麼樣 |
| `GET` `POST` `DELETE` | `/v1/sources` · `/probe` · `/:id` | 聯邦訂閱：列出、探測、訂閱、退訂 |
| `GET` | `/v1/sources/:id/posts` | 某個來源的貼文 |
| `GET` | `/v1/directory/servers` | 站台目錄（FediDB） |
| `GET` `POST` `DELETE` | `/v1/links` … | 連結 Mastodon 帳號（OAuth） |
| `POST` `PUT` `DELETE` `GET` | `/v1/moderation/…` | 檢舉、封鎖 |
| `GET` `POST` `DELETE` | `/v1/operator/…` | 自動隱藏的人工複審（`OPERATOR_TOKEN`） |
| `GET` | `/.well-known/webfinger` · `/ap/users/:username` · `/ap/posts/:id` | ActivityPub |
| `POST` | `/ap/inbox` · `/ap/users/:username/inbox` | ActivityPub inbox（HTTP Signature） |
| `GET` | `/.well-known/apple-app-site-association` · `/assetlinks.json` · `/api-catalog` | 平台綁定、API catalog |

</details>

<details>
<summary><b>儲存怎麼分：D1 是索引，R2 是內容</b></summary>

```
D1                           users、posts 索引／熱窗、reactions、topics、reports、
                             blocks、sources、followers、linked accounts／OAuth
R2 posts/<postId>.json       貼文內文的永久真相
R2 auth/*                    passkey、Apple link、一次性 WebAuthn challenge
R2 fediverse/keys/*          ActivityPub 私鑰
R2 fediverse/{objects,urls}  ingest 去重 marker
```

會被查詢、計數、排序或過濾的資料都在 D1；R2 只留整份按 exact key 讀回的物件。feed 熱路徑是零次 R2 讀取。反應以 `(post_id, user_id)` 為主鍵並即時計數，沒有會漂移的計數器。

</details>

<details>
<summary><b>Gemini Flash</b></summary>

降溫預設走 `packages/core` 的規則引擎：確定性、離線可跑、手機和伺服器結果一致。設好 `AI_GATEWAY_BASE_URL`、`GEMINI_API_KEY`、`GEMINI_MODEL` 之後改走 Cloudflare AI Gateway 打 Gemini Flash。不管哪一條：模型只產出文字，熱度與 engine 標籤是我們自己算的；空的、超長、比規則版還熱的改寫會被丟掉；`softenedBy` 誠實標示實際用了哪一個。

</details>

## 🤝 參與

歡迎 PR。動手之前請先讀 [`CLAUDE.md`](CLAUDE.md) —— UI 規則（rule 1–11）每一條背後都有踩過的坑，尤其是 **rule 8：沒有假資料**。進行中的大改在 [`docs/specs/`](docs/specs)。

```bash
bun run check-types && bun run test   # 送 PR 前
```

## 🙏 致謝

- 讀進來的每一則貼文都屬於寫下它的人，和提供它的站台：[klog.tw](https://klog.tw)、[social.slat.org](https://social.slat.org)、[taiwan.wtf](https://taiwan.wtf)、[g0v.social](https://g0v.social)、[matters.town](https://matters.town)、[mistyreverie.org](https://mistyreverie.org)、[mastodon.social](https://mastodon.social)、[mstdn.jp](https://mstdn.jp)。
- 站台目錄資料來自 [FediDB](https://fedidb.org)。
- 建在 [Expo](https://expo.dev)、[Hono](https://hono.dev)、[valibot](https://valibot.dev)、[SvelteKit](https://svelte.dev)、[Cloudflare Workers](https://workers.cloudflare.com)、[ONNX Runtime](https://onnxruntime.ai)、[react-native-mmkv](https://github.com/mrousavy/react-native-mmkv) 之上。

---

<div align="center">
<sub>沒有讚、沒有轉發、沒有排行榜。<br/>你已經看夠多和平訊息了，現在去喝杯水吧。🧋</sub>
</div>
