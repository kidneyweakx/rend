# xrend (軟) — Repository Guide for Claude

Threads 的反面。一個「反炎上」的社群：沒有讚、沒有轉發、沒有排行榜，貼文送出前會先被降溫，晚上 11 點之後只准聊食物，滑太久會出現水豚叫你去喝水。

Expo Router 手機 App + Hono/D1/R2 API + 一個共用的 domain package。bun workspaces，沒有 build orchestrator。

## Agent operations (read first, every session)

- **UI 規則在下面（rules 1–11），寫任何 UI 之前先讀完。** 這些規則不是風格偏好，每一條背後都有踩過的坑。
- **Domain 邏輯的唯一來源是 `packages/core`。** 降溫器、熱度偵測、宵夜時間、防捲計時、valibot schema 都在那裡。App 和 API 呼叫同一份函式 — 這是為什麼 compose 畫面的預覽跟伺服器實際存下來的字一模一樣。不要在 app 或 api 裡重寫一份。
- **Never read, print, or commit**: `apps/api/.dev.vars`（本機 secrets）、任何 `.env*`。`.dev.vars.example` 和 `.env.example` 才是可以動的。
- **Verify before claiming done**: `bun run check-types && bun run test`。動到 `packages/core` 的話，測試一定要跟著改（排序器現在是 `packages/core/src/ranking.ts`，跑在手機上）。
- **MMKV 需要 native build。** `bun run ios` / `bun run android`，Expo Go 跑不起來（MMKV 是 Nitro module）。`expo-sqlite` 和 `onnxruntime-react-native` 也是原生模組，同樣的限制。
- **開工前先讀 `docs/specs/`。** 主要設計是 `2026-08-05-client-owned-feed-cups-design.md`（演算法搬到 client、杯子／配方 UX）。它的 §21.2、§23、§24 是決策紀錄 —— 衝突時**以 spec 為準**，並回頭修這裡。
- **伺服器是懶的，而且要一直懶下去。** 它只做全站規則（降溫、`too_hot`、宵夜、檢舉／封鎖／隱藏、暴力模式可見性）和供應（`POST /v1/feed/candidates`）。**伺服器不排序任何東西** —— `GET /v1/feed` 回 410，話題頁是新到舊。新功能先問「手機自己做得到嗎」，做得到就不要加 endpoint。

## Layout

| Path | Purpose |
|------|---------|
| `packages/core/` | 共用 domain：`heat.ts`（吵架偵測）、`soften.ts`（降溫器）、`night.ts`（宵夜模式）、`grind.ts`（防捲）、`topics.ts`（話題）、`sources.ts`（聯邦來源）、`source-menu.ts`（聯邦飲料單）、`fediverse/`（聯邦讀取器＋匯入規則，Worker cron 與手機共用）、`subscription.ts`（訂閱狀態與 AI 額度）、`schemas.ts`（valibot 線上契約）、`categories.ts`、`reactions.ts`、`handles.ts` |
| `apps/api/` | Cloudflare Worker：Hono + valibot + **D1（索引）+ R2（內容）**。**沒有排序器**（排序在手機，`packages/core/src/ranking.ts`），`src/ai/` 是 Gemini Flash 的接口（含額度與 soften token），`src/billing/` 是 RevenueCat，`src/fediverse/` 是 ActivityPub，`src/links/` 是外部帳號 OAuth |
| `apps/api/migrations/` | D1 schema。**唯一的 source of truth** —— 測試用的 `__tests__/fake-d1.ts` 直接讀這裡的 `.sql` 跑進 `bun:sqlite`，所以 schema 跟程式漂開會直接紅 |
| `apps/mobile/` | Expo Router App |
| `apps/mobile/components/cups/art/` | 杯子、水豚、飲料單的 SVG 插畫與 `teaPalette()`。見 rule 12 |
| `apps/mobile/libs/search/` | 搜尋的本機那半邊（打字時零 request） |
| `apps/mobile/components/themed/` | **Theme-aware primitives。新的 UI 一律先用這些。** |
| `apps/mobile/context/ThemeContext.tsx` | 顏色的唯一來源 |
| `apps/mobile/constants/DesignSystem.ts` | `Spacing` `Radius` `Typography` `Shadow` `Motion` `Size`。靜態 token，**沒有顏色** |
| `apps/mobile/libs/storage/` | MMKV。`prefs`（帳號＋設定，不會被清）與 `cache`（feed 快照＋草稿，可以清） |
| `apps/mobile/libs/i18n/` | 扁平 dotted-key JSON。`zh-Hant.json` 是 source of truth |
| `apps/mobile/libs/api/` | 唯一會打 xrend API 的地方 |
| `apps/mobile/libs/fediverse/` | 手機直拉聯邦來源（預設）。唯一會直接打別人站台的地方，見〈聯邦訂閱〉 |
| `apps/web/` | SvelteKit，`adapter-static`、全預先渲染、**零 client JS**。落地頁、隱私政策、支援、使用條款。由 `apps/api` 那個 Worker 當靜態資源提供，不是獨立部署 —— 見下面〈網站與 Worker 共用一個網域〉 |
| `tsconfig.base.json` | 根目錄唯一一份 tsc 設定，core 和 api 用相對路徑 extends |

## 儲存分層：D1 是索引，R2 是內容

> **會被查詢、計數、排序、過濾的東西進 D1。只會被整份讀出來的內文留在 R2。**

會跨 D1／R2 或操作索引的存取函式收 `Store`（`src/storage/store.ts`）；只讀 exact-key
物件的 credential／challenge 函式仍收 bucket。路由裡用 `storeFor(c.env)`。

- **`posts.text` / `posts.original_text` 是有界快取，不是真相。** R2 的
  `posts/<id>.json` 才是永久檔案。cron 每 15 分鐘跑 `evictColdBodies()`，兩道閘
  取先到者：`TEXT_WINDOW_DAYS`（180 天）和 `TEXT_WINDOW_ROWS`（40 萬列）。
  **行數那道是給聯邦 ingest 用的** —— 它的量由別人的伺服器決定，而 D1 有 10 GB 上限。
- **驅逐只清內文欄位，永遠不刪列。** 那一列就是索引，刪掉等於把貼文下架而不是歸檔。
- **熱路徑（feed）必須是零次 R2 讀取。**「D1 查完再去 R2 撈 20 次」不算修好 ——
  那只是把 Class A 換成 Class B，一樣隨讀取線性成長。`__tests__/storage-split.test.ts`
  用一個會計數的 bucket 把這條釘死。
- **建立時最後寫索引，刪除時最先刪索引。** `putPost` 先 R2 後 D1，`deletePost` 反過來。
  中途死掉留下的是看不見的 R2 孤兒（無害、可掃回），不是「有索引沒內文」的空白貼文。
- **只有 `text` / `original_text` 會從 R2 讀回來。** 其它欄位一律來自那一列 ——
  所以隱藏／還原是一句 `UPDATE`，不會重寫封存的內文。
- **不要再手工做索引。** `authors/`、`srcposts/`、`users/`、`fediverse/usernames/`、
  `reactions/`、`blocks/`、`topics/`、`reports/`、sources/subscriptions、followers、
  linked accounts/OAuth 都已經變成欄位或資料表了。要按什麼查就加 index，
  不要再寫一種 key layout 讓每條寫入路徑記得同步。
- **反應數字是 aggregate 出來的，沒有計數器欄位。** 跟頁面查詢同一句 SQL
  （`REACTION_AGGREGATE`），所以沒有快取可以跟它宣稱描述的那些反應漂開。
  真的需要更快，那就做「在同一個交易裡維護的計數器」—— **不要**做放在旁邊的快取，
  會漂移的計數就是 rule 8 說的那種假數字。
- **封鎖在 D1 查詢裡，不在 ranker 裡。** 主 feed／搜尋的候選查詢先排除一次，
  `getPostsForViewer(..., { publicView: true })` 在回傳 body 與反應的同一句 SQL 再檢查
  hidden／raw／block，補掉兩段讀取間的空窗。話題頁與來源頁可能因此回短頁；不要為了
  填滿頁面把被封鎖的內容送出去。

## The product rules, in code

這四件事是 xrend 之所以是 xrend 的原因。改之前先確定你知道自己在拆什麼：

1. **降溫器**（`packages/core/soften.ts`）— 貼文在 API 端被改寫後才存下來。Client 端跑同一個函式做即時預覽。
2. **算了啦**（`app/compose.tsx` + `POST /v1/posts` 回 422 `too_hot`）— `heat.level === 'hot'` 的草稿**沒有發布按鈕**。不是確認對話框，不是警告，是那顆按鈕不存在。伺服器也擋，所以改過的 client 繞不過去。
3. **宵夜模式**（`packages/core/night.ts`）— 23:00–04:00 台北時間只收 `food_treaty`。**伺服器說了算**，手機時鐘沒有投票權。
4. **防捲機制**（`packages/core/grind.ts`）— 連續滑到**水豚指數**設定的時間（1／5／15／30 分鐘，預設 15）就出現水豚，蓋住畫面**一分鐘**。累加器放在 ref，只有「什麼時候能按掉」是 React state；倒數是畫水豚那個畫面自己的 state，不在 hook 裡。

   三件事不要拆掉：**指數沒有「關掉」**（30 分鐘已經是最鬆的，我們不自己蓋逃生門）；**水豚是 `Modal` 不是畫面內的 overlay**（浮動 tab bar 是 navigator 畫的，畫面內的 overlay 會讓「找找看」還在一根手指之外）；**App 進背景時計時要停**（`pauseGrind`／`resumeGrind`）—— 不停的話指數設 1 分鐘時，每次回到 App 水豚都已經在等你了，而那是一句關於你沒做過的事的謊。

還有一條寫在 `packages/core/src/ranking.ts` 裡、但值得在這裡再講一次的：**互動數不是排序訊號**。不是反應數、不是留言數、不是停留時間。會用互動排序的 feed 最後都會學會獎勵最會激怒人的東西，那正好是我們的相反。排序只看軟度、新鮮度和使用者自己宣告的杯子配方（甜度、冰量、加料），剩下的是分類與作者的輪替 —— 而且全部在手機上跑，`toRankable()` 在排序器看到貼文之前就把反應數丟掉了。

訂閱制之後多了一個誘因：**留住訂閱者**，而留存的標準做法就是拉高使用時間 —— 那正好是 `grind.ts` 在對抗的東西。趁還沒有錢的時候先寫死（`spec.md` §4）：

> **訂閱轉換率和留存率不是產品決策的訊號。**
> 不要因為訂閱者留存低就放寬水豚，不要因為 AI 降溫用得少就讓規則引擎變爛，
> 不要因為某個分類的訂閱轉換高就給它更多曝光。

另一條護欄（D1 是索引、R2 是內容、feed 零次 R2 讀取）在上面〈儲存分層〉。

### 話題（`packages/core/topics.ts`）

Threads 的 topic，反過來做：

- **標籤也要過降溫器，而且門檻是零容忍。** 貼文可以「有點熱」然後被軟化；標籤是一整串對話的永久名字，沒有軟化版本。所以 `analyzeHeat` 只要抓到**任何**訊號就退回 —— `#垃圾` 當句子連 warm 都不到，當房間名字還是不行。
- **話題目錄按軟度排，不按數量。** 「最軟的話題」越吵的排越後面。這是 trending list 的相反，不是它的變體。不要加「熱門話題」。App 的搜尋分頁用手機自己的候選庫算（`libs/search/local.ts` 的 `localTopicDirectory`，零 request）；`GET /v1/topics` 留給網站和其他 client。
- **話題頁（`GET /v1/topics/:topic`）是新到舊**，讀剛好 `limit` 列，不排序。宵夜模式在 SQL 裡套（`listTopicPosts` 的 `categories`），不是靠排序器丟掉。
- 話題就是 ActivityPub 的 hashtag，federate 出去原樣不動。

### 搜尋（`app/(tabs)/search.tsx`、`libs/search/local.ts`、`apps/api/src/routes/search.ts`）

**打字只找手機上的，按搜尋才問伺服器**（spec §10.2）。打字時搜候選庫（`searchReservoir`）、手機的來源清單、飲料單，零 request；避雷與暴力模式在這裡照樣生效 —— 搜尋不是繞過避雷的側門。結果只用四個產品詞：人物（一律是聯邦帳號，站內沒有追蹤）／話題／頻道／貼文。貼上 `@user@host`、`#tag@host`、個人頁或標籤 URL 會變成可以直接試喝的卡片（core 的 `resolveSourceInput`），裸網域開那家分店。

伺服器那半邊：R2 沒有全文索引，我們也不假裝有：

- 話題搜尋是**完整**的（D1 `GROUP BY`）。
- 貼文搜尋用 D1 `LIKE` 掃完整個**熱窗**，不讀 R2。回應帶 `coveredSince`，畫面照實說「找了某日期之後的貼文」；被驅逐的更舊內文仍在 R2，但不在搜尋範圍內。
- `%` / `_` 是使用者輸入的普通文字，進 `LIKE` 前一定要 escape，不能偷偷變 wildcard。
- 比對同時吃「降溫後」和「原文」—— 你搜自己打過的字，應該要找得到自己那篇，即使系統改寫過。

**安靜地截斷結果，然後讓畫面看起來像搜了全部，就是假資料。**

### 我的貼文（`GET /v1/posts/mine`、`app/settings/my-posts.tsx`）

作者能不能刪自己的貼文，不可以取決於排序有沒有選中它。

- **作者是 `posts.author_id`，索引是 `posts_author`。** `putPost()` 寫一列就同時完成
  發佈與作者索引，不再有第二個 `authors/` 物件可能漂開。
- **分頁是 D1 range scan。** post id 的反轉 timestamp 讓 `ORDER BY id` 直接是新到舊，
  因此「我的貼文」不會因掃描預算而只列出一部分。
- **被檢舉隱藏的貼文照樣列出來**，這是作者唯一還碰得到它們的地方。所以 `PostSchema` 有 `hidden`，`PostCard` 看到就畫「被檢舉後收起來了」。**隱藏的貼文畫得跟正常的一樣，等於跟作者說他的文還在。**

### Operator review（`apps/api/src/routes/operator.ts`）

自動隱藏是暫時的，不是判決。`AUTO_HIDE_REPORT_THRESHOLD` 個人就能把任何東西下架 —— 包括從別的站台拉進來的別人的貼文 —— 所以一定要有人能看、能還原。

- **`GET /v1/operator/hidden` / `POST .../restore` / `DELETE ...`**，用 `OPERATOR_TOKEN` 這個 bearer secret，**不是**帶 operator 旗標的帳號：旗標藏在 session token 後面，而 session token 掉一支手機就變成別人的。
- **沒設 `OPERATOR_TOKEN` 就整組 404**（不是 401）—— 跟 federation、passkey 同一套邏輯。收真實使用者之前一定要設，不然自動隱藏沒有回頭路。
- **還原會一併刪掉那些檢舉。** 留著的話同一批已經判過的檢舉會在下一則進來時又把它推過門檻，還原只撐到下一次檢舉為止。
- **回應不含檢舉人 id。** 判斷內容不需要知道誰檢舉的，而
  `reports` 的 `(post_id, reporter_id)` primary key 已經保證三列就是三個人 ——
  那本來就是唯一需要身分來確認的事。

## Mandatory rules — read before writing UI code

### 1. Buttons → `ThemedButton` / `ThemedIconButton`

```tsx
import { ThemedButton, ThemedIconButton } from '@/components/themed';

<ThemedButton label={t('compose.publish')} onPress={publish} size="lg" fullWidth />
<ThemedButton variant="secondary" label={t('common.cancel')} onPress={close} />
<ThemedButton variant="destructive" label={t('post.delete')} onPress={remove} />

<ThemedIconButton
  accessibilityLabel={t('common.close')}
  icon={(color, size) => <Ionicons name="close" size={size} color={color} />}
  onPress={close}
/>
```

**不要每個畫面自己刻一顆 `PrimaryButton` / `CtaButton`。** 真的需要新 variant 就擴充 `ThemedButton`，但先討論。

#### Sizing

- `sm`（36 min-height）— chip、inline action
- `md`（44 min-height，預設）— 符合 iOS HIG / WCAG 2.5.5
- `lg`（54 min-height）— 主要 CTA：發布、算了啦

#### Stretching

`fullWidth` 用的是 `alignSelf: 'stretch'`，所以按鈕只會變寬、**永遠不會變高**。在 column 方向的 parent 裡對按鈕下 `flex: 1` 會讓它撐滿整個剩餘高度 — 這就是那個 bug。兩顆並排時，各自包一層 `<View style={{ flex: 1 }}>`，內層按鈕給 `fullWidth`。

#### Accent 上面的文字顏色 — **不要寫死**

`ThemedButton` 會呼叫 `readableTextOn(accent)` 決定要白字還是接近黑的字。使用者可以自訂 accent，挑到淺色（奶茶、淡藍）時白字的對比會低到看不見。這個 helper 守的是 WCAG AA-large（3:1）。

自己要在 accent 底色上畫字的時候：

```ts
import { readableTextOn } from '@/components/themed';
const fg = readableTextOn(theme.accent);
```

### 2. Text → `ThemedText`（或 Typography token）

```tsx
<ThemedText variant="headlineLarge">{t('feed.title')}</ThemedText>
<ThemedText variant="bodyMedium" tone="secondary">{t('feed.empty.body')}</ThemedText>
<ThemedText variant="caption" tone="error">{t('error.offline')}</ThemedText>
```

`scale` prop 只有一個用途：降溫器讓熱貼文縮小（`visualDamping()`）。其他地方不要用。

已經在 styled component 裡面、`ThemedText` 太重的話，從 `constants/DesignSystem` import `Typography` 展開。**絕對不要**寫 `fontSize: 14, fontWeight: '600'`。

### 3. Surfaces / cards → `ThemedSurface`

```tsx
<ThemedSurface variant="card" padded />     // 一般卡片
<ThemedSurface variant="elevated" />        // sheet / modal
<ThemedSurface variant="outlined" />        // 只有邊框
<ThemedSurface variant="sunken" />          // 凹進去的區塊，例如降溫預覽
```

真的要 inline：`{ backgroundColor: theme.background.secondary, borderColor: theme.glassBorder, borderWidth: 1 }`。

### 4. 顏色來自 `useTheme()`，不寫死 hex

| ❌ Don't | ✅ Do |
|---------|------|
| `color: '#FFFFFF'` | `color: theme.text.primary`（或 `<ThemedText />`） |
| `backgroundColor: '#1A1A1A'` | `backgroundColor: theme.background.secondary` |
| `borderColor: '#2A2A2A'` | `borderColor: theme.glassBorder` |
| `backgroundColor: '#C89F7B'` | `backgroundColor: theme.accent` |

Hex 只有三個地方合法：

- `ThemeContext.tsx` 裡 `THEMES` 的品牌色
- `components/themed/contrast.ts` 的 `ON_DARK` / `ON_LIGHT`
- `constants/DesignSystem.ts` 的 shadow color

在畫面裡加一個 `const BG = '#0A0A0A'` 就是反模式 — 使用者換主題的時候那個畫面不會跟著變。

### 5. 不要打斷 `themeMode` / `tintIntensity` / `increaseContrast`

`ThemeContext` 已經把這三顆旋鈕接進 `resolvePalette()` 了。自己推導顏色的話，從 `theme.*` 推，不要從 `THEMES.milk.text.primary` 推。

light 和 dark 都是真的實作，不是 dark 硬撐。新增 theme 的時候兩套 palette 都要給。

### 6. Touch targets

最小 `44 × 44`（iOS HIG / WCAG 2.5.5）。`ThemedButton size="md"` 已經符合；自己刻的話用 `Size.minTouchTarget`。反應 pill 看起來比 44 小，但它的 `minHeight` 是 44 — 不要為了視覺再調小。

### 7. Haptics

用 `hapticsBridge`：`selection`（選擇）、`tap`（導航）、`success`（完成、算了啦）、`warning`（有風險的動作）。`ThemedButton` 預設會挑對的那個，只有真的有理由才覆寫 `haptic="…"`。

### 8. 沒有假資料 — 一次都不行

任何看起來像真實、計算過、屬於某個使用者或某篇貼文的資料，**都必須來自真實來源**。拿不到就顯示真的 loading 或 error，不要生一個看起來很合理的東西塞進去。

明確禁止：

- ❌ **hash / seed / random 生出看起來很像算過的數字**。分析失敗就回 `null`，畫錯誤狀態。
- ❌ **在通用畫面裡寫死某篇貼文的內容**（作者名、貼文內文、反應數）。
- ❌ **production code path 上的 mock 陣列**（`const SAMPLE_POSTS = [...]`）。Mock 只能待在 `__tests__/` 或 `apps/api/scripts/seed.ts` 這種明確的 dev 工具裡。
- ❌ **假的計數、統計、排名**。
- ❌ **對降溫來源說謊**。`softenedBy` 是 `'none' | 'rules' | 'gemini-flash'`，UI 顯示哪一個就是哪一個。regex 改的字不准掛 AI 標籤。
- ❌ **編造熱度訊號**。`HeatSignal.match` 一定是輸入裡真的出現過的子字串 — 我們不會跟使用者說「這看起來很政治」卻指不出是哪個字。

三種真實狀態：

| State | 畫什麼 |
|-------|--------|
| `loading` | Skeleton — 而且只在冷啟動 |
| `ready` | 真的值 |
| `error` / `null` | 「拿不到貼文」— 明確表示**沒有資料**，不是猜的 |

判斷標準：**這個畫面截圖出去，會不會讓人以為我們知道其實我們不知道的事？** 會的話就是假資料。

### 9. State ownership → render state 要小、要近

React state 是給「會改變畫面」的值用的。不要把每個互動、每次 scroll tick、每個 async 階段都塞進畫面根部。

| State kind | Default owner |
|------------|---------------|
| 手勢／動畫／scroll tick | Reanimated `SharedValue` 或 ref |
| in-flight flag、AbortController、不會被 render 的東西 | `useRef` |
| 從 props/state 推得出來的值 | `useMemo` 或直接算，不要鏡射成 `useState` |
| 會跨畫面的偏好設定 | MMKV + `useMMKV*` hook |
| Modal 開關、目前分類 | 渲染那個控制項的最小 component |
| 大的 async resource（`data/loading/error`） | 一個 reducer，不是三個散在畫面裡的 setter |

實例：`useFeed()` 是一個 reducer，`useGrindLock()` 把累加器放在 ref、只有 `locked` 是 state。加新的 feed 控制項之前先問：這個 state 該不該待在 feature hook、child component、`SharedValue`、或 reducer 裡。

### 10. Navigation feel → first paint 前不准 `await`

Skeleton 只給**冷**啟動。資料明明在本機卻閃了一下 skeleton，那是 bug。

**Budget**：點下去 → 第一幀就要有真的東西（標題、貼文），不是骨架。

1. **同步讀快取。** MMKV 是同步的 — 在 `useState(() => …)` / `useReducer(…, init)` 裡直接讀。渲染形狀是 `data ?? <Skeleton/>`，不是 `loading ? <Skeleton/> : data`。
2. **`useFocusEffect` 是 refresh trigger，不是 load trigger。** 一定要有冷卻或 key guard，而且是靜默刷新 — 不要清掉 state 再放一次骨架。發文後用 `invalidateFeed()` 讓下一次 focus 立刻重抓。
3. **不要把 I/O 包進 `InteractionManager.runAfterInteractions`。** 那會連快取命中都等動畫跑完。要延後的是昂貴的 setState，不是 fetch。
4. **不要為了兩個畫面之間的 state 加新的 top-level Context。** 用 MMKV hook 或 feature store。

Checklist：

- [ ] 快取命中 → 第一幀是真內容，不是骨架
- [ ] 切 tab 回來 → 看不到重新載入
- [ ] mount 到 first paint 之間零個 `await`
- [ ] `status: 'cold'` 只在「這台裝置從來沒有快取過」時出現

### 11. UI 字串一律 `useT()`。JSX 裡不准有裸英文或裸中文

```tsx
import { useT } from '@/libs/i18n';

const t = useT();
<ThemedText>{t('settings.title')}</ThemedText>
```

- **新的 key 先加到 `libs/i18n/locales/zh-Hant.json`。** xrend 是台灣的 app，中文是 source of truth，英文是翻譯。`TranslationKey` 從 `typeof zhHant` 推出來，打錯字是 compile error，沒有 codegen。
- Catalog 是**扁平的 dotted key**（`"feed.empty.title": "…"`），不是巢狀 — 這樣型別就只是 `keyof`。
- `en.json` 缺 key 會 fallback 到 zh-Hant 並在 dev 模式警告，不會渲染出 raw key。
- 不要翻譯品牌名（`xrend`、`Threads`）。

`ThemedButton label="發布"` 直接寫死中文一樣是 bug — 使用者的語言設定會失效。

### 12. 插畫 → `react-native-svg`，顏色從 `teaPalette()` 推

杯子、水豚店長、飲料單招牌都是 `components/cups/art/` 裡的 SVG（`Glyphs.tsx`、`palette.ts`）。

- **茶就是 accent。** `teaPalette(theme, isDark, tint?)` 從主題 token 混出每一個顏色：奶茶主題是奶茶、抹茶主題是抹茶、自訂 accent 也會重新泡一杯。分類的茶底用 `categoryTint()`。**SVG 裡一樣不准寫 hex**（rule 4）。light／dark 兩套都要看過 —— 「比茶深的黑糖」在 dark mode 要從頁面色混，不是從（淺色的）ink 混。
- **字不畫進 SVG。** 加料的名字是疊在畫上的 `ThemedText`（可讀、可放大、有 accessibilityLabel）；圖只是裝飾。甜度＝黑糖虎紋條數、冰量＝冰塊數、加料種類＝珍珠（語意）／布丁（人物）／椰果（形式）、大小＝濃度 —— 全部是**次要**提示，旁邊一定印著字（spec §17）。
- **動畫只動 transform／opacity，Reduce Motion 下全部停。** 閒置動畫（水豚呼吸、珍珠浮、閃光）是 `withRepeat` 的 shared value，不過 React state。
- **不要生假料。** 空杯就是空杯，不畫「裝飾用」的珍珠 —— 杯子裡的每一顆球都代表一顆真的加料。

## Anti-patterns — 不要重蹈

- **`color: '#FFFFFF'` 疊在 `backgroundColor: theme.accent` 上** → 淺色 accent 下看不見。用 `ThemedButton` 或 `readableTextOn()`。
- **column parent 裡的按鈕給 `flex: 1`** → 撐滿整個高度。用 `fullWidth`。
- **每個檔案自己刻 `PrimaryButton`** → padding / radius / 對比慢慢飄走。
- **inline `<Text style={{ fontSize: 17 }}>`** → 脫離 Typography scale。
- **`shadowColor: '#000'` 寫在十四個地方** → 用 `Shadow.subtle / .medium`。
- **在 render path 上放 mock 陣列或 hash 出來的假數字** → 見 rule 8。
- **對降溫引擎說謊** → `softenedBy` 說什麼就是什麼。
- **畫面根部堆 20 個 `useState`** → 見 rule 9。
- **scroll / 手勢每一 tick 都過 React state** → 見 `useGrindLock`，用 ref。
- **`setLoading(true)` + `await` 在 mount** → 熱啟動會閃骨架。見 rule 10。
- **無條件重抓的 `useFocusEffect`** → 切 tab 感覺很冷。
- **在 app 或 api 裡重寫一份降溫／熱度邏輯** → 預覽跟實際存下來的會不一樣。用 `@repo/core`。

## Workflow

```bash
bun install
bun run check-types          # bun --filter '*' → 每個 workspace 的 tsc --noEmit
bun run test                 # bun --filter '*' → core + api + mobile 的 bun test
bun run dev                  # bun --filter '*' → api 和 mobile 的 dev server

# API
cd apps/api
cp .dev.vars.example .dev.vars   # 第一次
bunx wrangler d1 create xrend    # 第一次，把回傳的 database_id 填進 wrangler.jsonc
bunx wrangler d1 migrations apply xrend            # 本機
bunx wrangler d1 migrations apply xrend --remote   # 上線前
bun run dev                      # wrangler dev，localhost:8787
bun run seed                     # 灌一些本機貼文進去（dev 專用）

# App（需要 native build，Expo Go 不行）
cd apps/mobile
cp .env.example .env.local
bun run ios
```

`bunfig.toml` 把 linker 設成 `hoisted`。**不要拿掉** — Metro 和 Expo 的 autolinking 都假設扁平的 node_modules，isolated linker 會冒出一堆「找不到 module」但其實依賴都裝好了的錯誤。

## Where to look when something feels off

| Symptom | First place to check |
|---------|---------------------|
| 按鈕文字看不見 | `components/themed/contrast.ts`；確認有用 `ThemedButton` |
| 按鈕在不同畫面大小不一 | caller 大概用了裸 `Pressable`，或用 `flex: 1` 而不是 `fullWidth` |
| 換主題某個畫面沒反應 | 那裡寫死了 hex |
| 熱啟動閃骨架 | 該用 MMKV 同步讀來 seed state。見 rule 10 |
| 切 tab 又重跑一次載入 | `useFocusEffect` 少了冷卻 guard |
| 滑動卡頓 | 數一下畫面根部有幾個 `useState`；scroll tick 有沒有進 React state |
| 預覽的降溫結果跟發出去的不一樣 | 有人在 app 或 api 裡重寫了 `soften()` |
| 發文一直 422 | `analyzeHeat` 判定是 `hot`。那是設計，不是 bug — 那顆按鈕本來就該是「算了啦」 |
| 白天卻只看得到食物 | 伺服器在 `night_snack` 模式；檢查 `feedModeAt()` 和 worker 的時區 |
| 標籤一直被退回 | `checkTopic` 是零容忍，`analyzeHeat` 抓到任何訊號就退。那是設計 |
| 搜尋找不到明明存在的舊貼文 | 看 `coveredSince`；熱窗外的內文仍在 R2，但刻意不在搜尋範圍內 |
| 訂閱了但一直沒東西 | 先看 `lastProblem`。`auth_required` 是那個站關掉未登入讀取（g0v.social 的 tag 永遠是這個），不是網路問題 |
| 某些訂閱好像永遠不更新 | 每輪只跑 `USER_SOURCES_PER_RUN` 個，看 log 的 `deferred` |
| 搜尋打字時沒有伺服器的結果 | 那是設計（spec §10.2）。打字只找手機上的，按搜尋（或「去問伺服器」）才送出 |
| 飲料單上某一杯試喝說讀不到 | 試喝才是真相，飲料單只是寫下那天的事實。確認後改 `source-menu.ts`，不要在 UI 硬放行 |
| 分店的人物名冊是空的 | 那家不是 Mastodon（Misskey／matters 沒有 `/api/v1/directory`），或名冊上真的沒人勾 discoverable。直接輸入帳號仍然可以 |
| 杯子插畫在某個主題看不清楚 | 看 `components/cups/art/palette.ts`；dark mode 的顏色要從頁面色或 ink 混，不要從 card 混 |
| `GET /v1/feed` 回 410 | 那是設計。伺服器不排序了，client 用 `POST /v1/feed/candidates` |
| 同一篇文章出現兩次 | Matters 一篇會發 `Article` 加一個給 Threads 的 companion `Note`，id 不同 `url` 相同。`dedupeByUrl` 挑 `Article`（**不是挑比較長的 —— companion 反而比較長**），跨輪則靠 `fediverse/urls/` 那個 marker |
| 訂閱畫面晚上變很空 | 那是宵夜模式，`SourcePostsResponse.mode` 會是 `night_snack` |
| 手機直拉的來源一直沒新貼文 | 設定 → Fediverse 來源看狀態列。`auth_required` 等永久錯誤 24 小時才重試；一輪只讀 8 個、同 host 2 個，其餘排下一輪 |
| 刪掉的聯邦貼文還在 | 輪詢不收推播，要等下一次讀取的時間窗涵蓋到它。窗外的只能等候選庫 48 小時過期 |
| 下拉刷新拿不到新貼文 | refresh 必須是 `direction: 'head'`（lane cursor 送 null）；tail cursor 只會往舊的走 |
| 連結帳號的路由 404 | `MASTODON_LINK_REDIRECT_URI` 沒設 |
| `/v1/subscription` 全部 404 | `REVENUECAT_SECRET_KEY` 和 `REVENUECAT_WEBHOOK_SECRET` 要**兩個都設** |
| `/v1/push` 全部 404／手機從沒被喚醒 | `PUSH_WAKE_ENABLED` 要是字面上的 `true`。有設的話：只在台北 12 點、19 點那兩個小時送；帳號要至少追蹤一個來源；`push_devices.disabled_at` 有值就是 Expo 說過 `DeviceNotRegistered` |
| 「用 AI 再軟一次」按鈕沒出現 | `POST /v1/soften` 回應沒有 `quota` = 這個 instance 沒設 Gemini（三個變數少一個）。那是「沒有這個功能」，不是 bug |
| TestFlight 買了訂閱卻沒權益 | 那是 SANDBOX。production 本來就不開；staging 才設 `REVENUECAT_ALLOW_SANDBOX=true` |
| 按了 AI 發出去卻是規則版 | `softenToken` 沒驗過：超過 15 分鐘、草稿改過一個字、或別的帳號的 token。發文照樣成功，`softenedBy` 誠實寫 `rules` |
| 訂閱者的熱貼文還是 422 | 那是設計（不變式 B3）。門檻看的是**原文**的熱度，付錢買的是改寫品質，不是通過門檻 |
| App 變紅色 | 暴力模式開著。設定 →「暴力模式」關掉 |
| 開了暴力模式但沒有沒降溫的貼文 | 要等下一輪 cron。舊的那些當初就被擋掉了，不會回溯補進來 |
| 沒開暴力模式卻看到沒降溫的貼文 | `includeRaw` 漏傳了，或公開 detail read 沒用 `publicView` 再檢查 `posts.raw`。這是最嚴重的那種 bug |
| 系統不跳 passkey 視窗 | `app.json` 的 `ios.associatedDomains` 要跟 `WEBAUTHN_RP_ID` 一致，而且那個網域要真的用 HTTPS 提供 `apple-app-site-association` |
| Apple 登入一直 401 | `APPLE_AUDIENCES` 要包含 app 的 bundle id。`aud` 不符是**故意**擋掉的 |
| 登入路由 404 | `WEBAUTHN_RP_ID`（或 `FEDIVERSE_DOMAIN`）/ `APPLE_AUDIENCES` 沒設 |
| 別的站台追蹤不到 | `FEDIVERSE_DOMAIN` 沒設 → 所有 AP 路由 404。設了就要跟真實對外主機名一致 |
| inbox 一直 401 | 簽章驗證失敗。`verifySignature` 要求同時涵蓋 `(request-target)`、`digest`、`date`，而且 keyId 必須跟 actor 同 origin |
| 明明有圖的貼文卻沒圖 | 先看 `images_json` 是不是 NULL。是的話問題在 ingest：`attachments.ts` 會拒掉非 `https:`、`gifv`／video、SVG。不是的話問題在手機 —— `expo-image` 是原生模組，Expo Go 不會有圖 |
| 純圖無字的貼文一則都沒進來 | 那是設計。`htmlToText` 之後沒字就記 `skipped.empty`，見 spec §21.4 最後一段 |
| feed 忽然要讀 R2 | 有人把 `posts.text` 的熱窗 fallback 當成常態路徑了。見〈儲存分層〉。圖片 URL 刻意留在 D1 欄位就是為了不破這條 |
| 貼文列表出現空白卡片 | D1 有列但 R2 沒內文且熱窗已過。`getPosts` 應該把它丟掉 —— 檢查 `resolve()` |
| 測試說 schema 少一欄 | `migrations/*.sql` 是唯一真相，`fake-d1.ts` 直接讀它 |
| 讀取舊貼文時某個欄位是 undefined | 舊的列缺欄位。在 `storage/posts.ts` 的 `toPost()` 補預設值，不要在使用端加 `??`；新欄位一律給 `DEFAULT` |

## 帳號（`apps/api/src/auth/`、`apps/mobile/libs/auth/`）

沒有密碼、沒有 email、沒有匿名自動建帳號。兩種進來的方式：

- **Passkey**（預設）—— discoverable credential，`userVerification: 'required'`。登入畫面**沒有帳號輸入框**：憑證本身知道自己屬於哪個帳號。iCloud Keychain 同步，所以換手機直接進得去同一個 `軟爛的水豚`。
- **Sign in with Apple** —— 只送 `identityToken`，伺服器用 jose 對 Apple 的 JWKS 驗簽，並且**一定要檢查 `aud`**。少了 `aud` 檢查就是那個經典漏洞：Apple 幫別的 app 簽的 token 也是「Apple 簽的」。我們只留 `sub`（每個 app 不同的不透明 id），不要 name/email scope。

帳號本身沒變：一樣是 `u_<uuid>`、一樣是推導出來的中文 handle、一樣的 fediverse actor。加這些只是為了**救得回來** —— 以前手機掉了帳號就沒了。

規則：

- **一個帳號可以有多組憑證**（每台裝置一個 passkey，再加 Apple）。Settings 會列出來也可以移除，但**剩最後一組時拒絕移除** —— 拿掉就永遠進不來了。
- **Challenge 存在 R2、一次性、3 分鐘過期**，而且過期的也會被消耗掉（不然可以拿同一個 key 一直探）。
- **帳號在 verify 成功時才建立**，不是在 options 階段。中途放棄的 ceremony 不該留下空帳號。
- **`WEBAUTHN_RP_ID` / `APPLE_AUDIENCES` 沒設就 404**，跟 federation 一樣的邏輯。用錯 rpID 註冊的 passkey 不是「比較差的憑證」，是系統之後根本不會再提供的憑證。
- **`DEV_AUTH_SECRET` 只能在本機。** 它會開啟 `POST /v1/auth/dev`，等於一個密碼。production 設了就是把帳號送給知道字串的人。

### Session token 與「登出其他裝置」（`apps/api/src/session.ts`）

Token 是 `<userId>.<epoch>.<HMAC("<userId>.<epoch>")>`。那個 epoch 存在帳號紀錄裡（`StoredUser.tokenEpoch`），`POST /v1/session/revoke` 把它加一 —— **所有發出去過的 token 一次全部失效**，然後回一個新的給發起請求的那台裝置。

- **epoch 在 HMAC 涵蓋的範圍內。** 改掉它簽章就不對了，所以撤銷擋得住改過的 client。
- **`requireSession` 每一次請求都讀一次 D1 帳號列**，讀取路由也一樣。以前只有寫入路由檢查（`requireActiveAccount`，已經拿掉了），理由是「刪掉的帳號沒東西可讀」—— 那句話對，但跟撤銷無關：**被撤銷的 token 屬於一個活著的帳號**，後面有 feed、有貼文列表、有封鎖名單。只擋寫入的撤銷是設定畫面沒辦法誠實承諾的東西。
- **不動憑證。** 這是結束 session，不是移除掉在那支手機上的 passkey —— 那是同一個畫面裡另一個刻意的動作，而且最後一組拒絕移除。
- **`token_epoch` 有 schema default 0。** 新欄位也要在 migration 裡給安全預設，避免部署後把既有 session 全部拒絕。

App 端的守門在 `libs/auth/route-access.ts` 的 `routeAccess({ signedIn, guest })`，**每個 `<Stack.Protected>` 的 guard 都從那一份推導** —— 不是散在各畫面的 `session !== null`。漏掉守門的畫面會變成候選 initial route，第一次啟動就曾經因此直接開在伺服器目錄上。

- `session` 從 MMKV 同步讀（`useSession()`），所以第一幀就已經決定畫哪一邊，不會閃。
- **訪客模式是真的**（`useGuest()`，「先看看」）：`access.tabs` 和 `access.signIn` 對訪客**同時為真**，所以想寫入的時候登入畫面是疊上來，而不是把底下的 app 換掉。
- 因此「沒有 session」不等於「看不到東西」。任何假設「進得了 tabs 就一定有帳號」的程式碼都是錯的。

### 刪除帳號（`apps/api/src/account/delete.ts`）

App Review 5.1.1(v) 要求，但真正的理由更簡單：**貼文還在的「已刪除帳號」是一句謊話**。

- **衛星資料先刪，帳號紀錄最後刪。** 中途掛掉的話帳號還在，重試找得到、接得下去。反過來刪會把其他東西孤立在那裡，再也列舉不到。
- **索引清理不截斷。** 關聯資料用 D1 查詢／cascade 完整刪除；R2 只剩 exact key 或會翻到 EOF 的 credential index。`complete` 為舊 client 保留，但成功回應固定是 true。
- **聯邦的 `Delete` 要在刪金鑰之前送出。** 金鑰沒了就簽不出來，沒簽名的 activity 每個站台都會丟掉。
- **`requireSession` 會確認帳號還在。** session token 是無狀態 HMAC，帳號刪了 token 還是驗得過 —— 沒有這道檢查，留著自己 token 的人可以在要求刪除之後繼續發文。（這件事以前由 `requireActiveAccount` 只在寫入路由上做，現在跟 epoch 檢查一起併進 `requireSession`，讀取也一樣擋。）
- **帳號列最後刪。** 它 cascade followers／subscriptions／links／OAuth states，但放最後才能讓前面任何失敗仍可用同一個 session 重試。

### 網站與 Worker 共用一個網域（`apps/web/`）

`xrend.app` 是**同一個 Worker**：`apps/web` 建成靜態 HTML，掛在 `wrangler.jsonc` 的 `assets.directory`，API 路徑靠 `run_worker_first` 先走 Hono。

```
xrend.app/                      → apps/web 的預先渲染 HTML
xrend.app/v1/*  /health         → Hono
xrend.app/.well-known/*  /ap/*  → Hono
```

- **`/.well-known` 一定要留在 Worker 上。** 網站如果是獨立部署（Pages）佔著 apex，AASA 就得在 Svelte 專案裡放一份靜態複本 —— 那樣 Apple app id 就有**兩個真相來源**，而且會無聲地漂開。`well-known.ts` 整個檔案存在的理由就是防這件事：沒設定就 404，因為寫錯的 AASA 比沒有更糟，iOS 會快取。
- **API 不放子網域**，因為 AASA 和 WebFinger 的路徑是別人的規格釘死在 apex 上的。放 `api.xrend.app` 還是得把那兩條導回來。
- **`build/` 沒進 git**，所以 `bun run deploy`（在 `apps/api`）會先建 web 再 `wrangler deploy`。跳過那一步就是部署一個過期的網站，或是直接因為找不到目錄而失敗。
- 網站是**零 client JS**（`csr = false`）。那四頁是隱私政策、EULA、支援和說明 —— App Review 會開它們，爬蟲也會，內容應該在 HTML 裡而不是在 hydration 之後。

### iOS build（`apps/mobile/eas.json`）

**`eas.json` 有嚴格 schema 驗證，放不了註解。** 連 `"//": "…"` 這種鍵都會被拒（`"cli.//appVersionSource" is not allowed`），所以理由寫在這裡：

- **`appVersionSource: "remote"`** —— build number 由 EAS 管，不放 `app.json`。兩個人同一天出版本不會撞號，被退件之後重建也不用為了加一而 commit。
- **preview／production 一定要在 profile 的 `env` 設 `EXPO_PUBLIC_API_URL=https://xrend.app`。** `EXPO_PUBLIC_*` 會在 build 時寫進 bundle；git-ignored 的 `.env.local` 不會被 EAS 上傳。漏掉就會 fallback 到手機自己的 `localhost:8787`，TestFlight 只會一直 loading。
- **`ios.config.usesNonExemptEncryption: false`**（在 `app.json`）—— 出口合規。xrend 只用 HTTPS/TLS 和平台自己的 passkey、鑰匙圈加密，全部豁免。不設的話每一次 TestFlight 上傳都會問同一個問題。
- **`ios/` 是 gitignore 的，EAS 會自己跑 `expo prebuild`。** 所以本機那份 native 專案再舊都不影響 EAS build —— 它只影響 `bun run ios`。`usesAppleSignIn` 和 `associatedDomains` 是在 EAS 上被 prebuild 讀進去的，capability syncing 也是在那時候把 Sign in with Apple 和 Associated Domains 開到 App ID 上。
- **`appleTeamId: 538MCM44UX`**（Savori Inc.）—— App ID `app.xrend` 必須在這個 team 底下。

Build script（root 和 `apps/mobile` 都能跑）：

| Script | 跑在哪 | 用途 |
|---|---|---|
| `build:ios:sim` | 本機 | 模擬器 build，**不用簽章**，迭代最快 |
| `build:ios:local` | 本機 | 產出可上傳的 `.ipa`。要 Xcode + fastlane + CocoaPods |
| `build:ios:prod` | EAS 雲端 | 排隊比較久，但不吃你的機器 |
| `submit:ios` | — | 把最後一個 build 送到 App Store Connect |

`--local` 只是把 EAS 的建置步驟搬到你的機器，**憑證還是跟 EAS 拿**（所以還是要登入）。root 的那幾個是 `--cwd` 直接委派，不是 `--filter '*'` —— 這些是互動式、只有 iOS 的指令。

### AASA / assetlinks（`apps/api/src/routes/well-known.ts`）

由 Worker 自己提供，因為 **Worker 就是那個網域** —— passkey 的 rpID、ActivityPub 的 host、API 是同一個 hostname，沒有另一台 web server 可以放靜態檔。

`APPLE_APP_IDS` 是 `TEAMID.bundleid`，**故意不從 `APPLE_AUDIENCES` 推導** —— 後者可能放 Services ID，那不是 app id，寫錯的 AASA 比沒有更糟，因為 iOS 會快取而且之後就不再提供那個 passkey。

## 聯邦宇宙（`apps/api/src/fediverse/`）

xrend 是一個 ActivityPub 伺服器。兩個方向：

**出去** —— WebFinger + Person actor + inbox/outbox + HTTP Signature。Mastodon 或有開聯邦的 Threads 帳號可以直接追蹤 `@u8d9b9551@你的網域`，發文會簽章推送到每個 follower 的 inbox。

**進來** —— 兩條路，讀取器與匯入規則是同一份（`packages/core/src/fediverse/`）：

- **手機直拉（預設）**：使用者自己加的來源由手機讀，清單只在手機上，xrend 不知道。見下面〈聯邦訂閱〉。
- **伺服器 cron**：operator 的預設來源，以及使用者選擇「交給 xrend 代抓」的來源，讓新站台第一天就有東西可以滑。

`FEDIVERSE_DOMAIN` 沒設的話**整組關掉**（所有 AP 路由 404、cron 什麼都不做）。這是故意的：actor 文件裡的每個 id 都帶主機名，用錯的主機名發出去，別的伺服器會抓走、快取，然後再也連不上。

### 匯入別人的貼文，規則比自己發文更嚴

這是全站唯一一個「我們發布不是自己收到的文字」的地方，所以：

1. **熱的貼文直接不收。** xrend 不會把一場架降溫之後轉貼；是不接。只有 calm 和 warm 進得來，warm 走跟本地貼文一樣的降溫器。
2. **原文一定留著，而且一定連得回去。** `originalText` 存原封不動的文字，`remote.url` 指向正本，卡片一定要渲染 `<RemoteAttribution>`。把別人的句子改寫完再把真的那句藏起來，就是替人捏造發言。
3. **分類由人宣告，不推測。** `#caturday` 是貓狗卡路里，因為有人在 `FEDIVERSE_SOURCES` 裡寫了。使用者自己加的來源也一樣 —— 訂閱的時候要選分類，第一個註冊的人說了算，後面的人沿用（見下面「聯邦訂閱」）。
4. 只收 public、非 sensitive、非轉推。有 content warning 的直接跳過 —— xrend 沒有地方放警告，把警告拿掉再貼是無視作者的意思。**這條在有圖之後從禮貌變成防線**：降溫器讀中文字，對照片零能力，所以作者自己標的 `sensitive` 是唯一擋在來源和一張沒人看過的圖之間的東西。
5. 收到 `Delete` 就真的刪掉。

### 圖片是參照，不是內容（`fediverse/attachments.ts`）

`PostSchema.images` 只有聯邦貼文會有東西 —— **沒有上傳路徑**，本地貼文永遠是 `[]`。

- **hotlink，不落地。** 存的是來源站台 media host 的 URL，手機用 `expo-image` 直接去載。作者刪圖就真的不見，xrend 不會變成第二個 host。代價是讀者 IP 會洩漏給每個來源站台 —— 這是明知的取捨，見 spec §21.4。
- **URL 進 `posts.images_json`（D1 欄位），不進 R2 body。** body 本來免費，但 feed 是零次 R2 讀取；從 body 取圖等於每張卡片一次 GET。所以 `evictColdBodies()` **不清**這一欄。
- **`attachments.ts` 是 trust boundary。** 只收 `https:`、只收點陣圖（`image/svg+xml` 明確拒絕 —— `image/*` 會放它過）、只收 Mastodon 的 `type: 'image'`（`gifv` 是 mp4）、四張上限、每個字串都有長度上限。
- **`preview_url` 優先於 `url`。** 原檔幾 MB，一頁 feed 四張是貴的滑動和不禮貌的取用。
- **不知道就是 null。** 沒有 `meta` 就 `width`／`height` 都是 null（半個比例比沒有更糟，它看起來像答案），`PostImages` 改用固定框加 `contain`；沒有 `description` 就 `alt` 是 null，VoiceOver 唸通用標籤，**不生一句描述**。這是 rule 8。
- **排序完全不看圖。** media bonus 不在第一版，因為那需要讀得懂圖的模型。

### 兩種進來的方式，不是備援關係

`FEDIVERSE_SOURCES`（舊名 `FEDIVERSE_TAG_SOURCES`，還讀得到）裡有兩種 entry：

- `{"host":"klog.tw","tag":"貓",...}` —— Mastodon 的 hashtag timeline。一次請求換二十則、多個作者，便宜。但那是 **Mastodon 的 client API，不是 ActivityPub**：Misskey 根本沒有這條路徑，而關掉 `timeline_preview` 的站台會對未登入的人回 422。
- `{"actor":"@hi176@matters.town",...}` —— 一個帳號的 ActivityPub outbox。整個聯邦宇宙都有，是某些站台唯一的入口。

**tag 是一個房間，actor 是一個人。讀不到就讀不到，不要偷偷換另一種代替** —— 那會給人他沒訂的東西。

實測過、而且從網域看不出來的事（`.dev.vars.example` 有完整註記）：

| 站台 | 情況 |
|------|------|
| `g0v.social` | 台灣最大的站，**hashtag API 對未登入一律 422**。只能用 `actor` entry 進去，每個帳號的 outbox 都是公開的 |
| `matters.town` | `matters-gateway-core`，**完全沒有 Mastodon API**。聯邦發佈 2026-07-28 才上線，開的人還很少，所以是涓流不是水流。而且擋連續請求擋得兇，actor 清單不要長 |
| `klog.tw`、`social.slat.org` | Mastodon，public timeline 開著，中文軟標籤量夠 |
| `mistyreverie.org` | Misskey。沒有 Mastodon tag API，`actor` 可以 |

**預設清單裡的標籤是刻意挑食物／貓／日常，不是 `#台灣`。** 那個標籤在這些站上幾乎全是政黨和預算的架 —— 正好是 xrend 存在的理由的相反。降溫器不是拿來洗一個本來就不該訂的來源的。

### 聯邦訂閱（`apps/api/src/routes/sources.ts`、`app/settings/fediverse.tsx`）

使用者自己加來源，讀進來的東西一樣過同一道門。**來源放在哪是每個來源各自選的**（spec §23）：

- **手機直拉（預設，訪客只有這個）**：`libs/fediverse/`。清單在 MMKV prefs、依 `localProfileKey` 分區；run state 與 `device_imports` 在 SQLite。貼文 id 前綴 `dev:`、delivery reason 帶 `via: 'device'` —— **不可以被算進伺服器 lane 的 `need`**，否則請求大小會洩漏你私下讀了多少。沒有伺服器身分，所以卡片沒有反應列、選單只有「不看這個作者」（本機 author avoid）。
- **交給 xrend 代抓**：下面這些規則。

兩邊都用「覆蓋時間窗」對帳（`core/fediverse/window.ts`）：輪詢收不到 `Delete`，所以一次讀取的時間範圍內消失或被改成不收的貼文要撤下，改過的就地更新；窗外不推論。

- **沒探測過就不給訂。** `POST /v1/sources/probe` 會真的去抓一次，回報 `readable`、`problem`、`sampled`/`usable`。這不是謹慎，是誠實：g0v.social 的 tag 永遠是 `auth_required`，憑感覺給一顆訂閱鈕等於發一列永遠空著的東西給人，而且看起來像 xrend 壞了。
- **`usable: 0` 但 `readable: true` 照樣可以訂。** 安靜的帳號不是壞掉的帳號，畫面照實說。
- **一個來源一個分類，第一個註冊的人宣告。** 貼文是共用的，兩個分類會變成同一則依讀的人不同而歸檔不同。後來的訂閱者沿用，UI 顯示回傳的那個而不是送出去的那個。
- **沒人訂的來源會解除註冊**（刪 subscription 後用 D1 `NOT EXISTS` 清 registry）。不然 cron 會為了一個沒人持有的訂閱，每十五分鐘去敲別人的伺服器。
- **每輪有預算，而且會講。** `dueSources` 按 `lastRunAt` 排（沒跑過的排最前），一輪跑 `USER_SOURCES_PER_RUN` 個，`summary.deferred` 報還有幾個沒輪到。**安靜地只服務前十二個，看起來會跟跟得上一模一樣。**
- **訂閱清單也吃宵夜模式。** `SourcePostsResponse.mode` 就是為了這個。不擋的話，「我只是在看訂閱」就是整個 app 唯一那條規則的破口。

站台目錄（`routes/directory.ts`）代理 FediDB。**照他們的順序出，不重排**：一份別人社群的名單，排序是別人的編輯權，我們自己弄一個榜只會更糟。FediDB 沒有單一網域查詢也沒有搜尋，所以已經知道網域的人走 probe —— 直接問那台伺服器本來就比較準。挑一個站台進的是分店頁（`app/source/branch/[host].tsx`），不是表單。

### 聯邦飲料單（`packages/core/src/source-menu.ts`、`app/source/menu.tsx`）

RSS reader 的「探索／推薦來源」，寫成一家手搖飲店的菜單，台灣優先。日常入口在搜尋分頁頂端、杯子編輯器、首頁「這杯今天比較淡」，技術管理仍在設定。

- **分店**（instance）、**品項**（一個分店上的一個 tag 或一個帳號，附**人宣告的**分類）、**套餐**（幾個品項一起點）。資料在 core，字串在 i18n。
- **編輯排序，不是榜。** 順序就是檔案裡寫的順序，沒有「熱門」架、沒有訂閱數。要加品項照檔案開頭的規則：匿名讀得到、最近有公開非 sensitive 的貼文、軟（食物／貓／散步／日常），而且**先實際讀過一次**。`menuItemProblems()` 有測試守著：每一行都要過 add 畫面同一套 `checkTagSource`／`checkActorSource`（含標籤零容忍熱度），tag 品項的分店必須真的開 tag 門。
- **不挑陌生人。** 具名帳號只放 operator 自己的 presets。其他人只從分店**自己的**公開名冊來（`core/fediverse/directory.ts`，Mastodon `/api/v1/directory` 只列本人勾了 discoverable 的帳號），照分店的順序、不帶任何數字、跳過 bot（多半是新聞轉貼）、自介只在 calm 時顯示（自介不降溫 —— 改寫別人對自己的描述是替人說話 —— 所以不 calm 就不顯示）。名冊由**手機直接讀**，伺服器不代理。
- **試喝（`TasteSheet`）→ 點這杯。** 飲料單上的每一行只是寫下那天的事實；訂之前一定試喝（`libs/fediverse/order.ts` 的 `tasteSource`，拒絕沒試喝過的 `orderSource`）。手機試喝會把讀到的貼文跑一次 `prepareRemoteNote`，畫面上三杯樣品就是**降溫後、真的會進來的字**；交給 xrend 試喝時沒有樣品，畫面照講。確認時沿用那次讀取匯入，不再敲一次（matters.town 擋連續請求）。
- **點這杯和加料是兩個選擇**（spec §10.3）。訂完才另外問「也加料到這杯」：tag → 珍珠（semantic），帳號 → 布丁（person，target 是 `remote:@user@host`，跟 importer 給貼文的作者 id 同一個）。走 `acceptMoreOption` 同一條路，revision + 1；五顆滿了就叫人去杯子頁換，不替人挑要丟哪顆。
- **套餐一杯一杯來**，不平行 —— 大部分品項在同一家分店，對同一台主機連發就是被限流的方式。讀不到的那杯照實標「今天讀不到」，不會進清單。

### 暴力模式（`routes/account.ts` 的 `PUT /v1/account/violent-mode`）

唯一一個把規則關掉的開關 —— 而且只關掉一半。

**它只改變「你看得到什麼」。** 開了之後 ingest 不再擋掉太吵的貼文，原封不動收進來標成 `raw`，而且**只有開了模式的帳號讀得到**。整個 App 變紅色，因為顏色就是那個提示：畫面上這些字沒有經過降溫器。

**三件它故意不碰的事**，而且要寫在畫面上不是只寫在註解裡：

| 不碰 | 為什麼 |
|------|--------|
| 發文的 422 | 「算了啦」沒有旁路，付錢也沒有。`spec.md` B3 說要釘死 |
| 宵夜模式 | 那條規則的意思就是「伺服器說了算」 |
| 水豚防捲 | 把使用者的時間賣回給他自己 |

`spec.md` §3.1 把「繞過降溫器」列在**不能賣**的清單上。暴力模式過得了那兩個檢查題（付錢的人在別人畫面上沒有更大聲、免費版沒有變爛），因為它動的是讀取那一側 —— **沒有任何別人的畫面因為你開了它而改變**。這條線很近，改的時候先重讀一次那一節。

實作上要保住的性質：

- **過濾是 default-deny。** `listCandidateLanes` / `listTopicPosts` 的 `includeRaw` 預設 false，忘記傳的路由會**少給**而不是多給。`c.var.violentMode` 由兩個 session middleware 都設（訪客是 false），不是 optional。
- **話題查詢 join `posts.raw`。** 不查那一欄，raw 貼文會在 feed 被擋住、卻能從它剛好帶的任何 tag 走進去。
- **公開 detail 查詢再檢查 hidden／raw／block**，補 candidate list 和 body read 之間的空窗。
- **收進來就是不降溫。** `text` 是作者真的寫的字、`softenedBy` 是 `'none'`、`heat` 是真的讀數。改寫完再說它降溫過就是 rule 8 講的那種謊。卡片上有「沒降溫」的 chip。
- **沒人開就不收。** `anyViolentMode()` 一輪做一次 partial-index lookup，沒人要的時候檔案庫不會為了以防萬一堆 raw 內容。
- **開關就是 `users.violent_mode`。** session middleware 從同一列取得 token epoch 與模式，不維護第二份旗標。

### 連結帳號（`apps/api/src/routes/links.ts`）

連上你在別站的 Mastodon 帳號，發文時可以順便發過去。

- **`MASTODON_LINK_REDIRECT_URI` 沒設就整組 404**，跟 federation、passkey、operator 同一套。註冊在一個回不到 app 的 redirect 上的 OAuth client 不是「比較差」，是每試一次就在別人伺服器上留一個永遠走不完的 app 註冊。
- **scope 只要 `write:statuses`。** 不是 `write`（含追蹤、封鎖、媒體），更不是 `read` —— 為了發一則貼文拿走人家整條時間軸不合理。要加的話，理由寫在加的那個 commit 裡。
- **授權開系統瀏覽器（`openAuthSessionAsync`），不是 WebView。** WebView 也能動，同時也讓 xrend 變成一個「合理會外洩 Mastodon 密碼」的地方。
- **`state` 存 D1、一次性、10 分鐘，過期的也會被消耗掉。** `DELETE … RETURNING` 讓兩個並行 callback 只有一個拿得到；它同時帶 userId 和 host，所以 callback 綁在發起它的那個請求上 —— 呼叫端不能改成別的 host，也不能完成別人的授權。
- **存之前一定 `verifyCredentials`。** 設定畫面上的 handle 要是發 token 那台伺服器確認過的，不是 client 自稱的。
- **送出去的是 `post.text`（降溫後）**，跟 federate 出去的同一份。送草稿等於推翻作者按下發布時做的選擇。
- **Cross-post 是每則各自決定，預設關，發完就清掉。** 常駐的「一律同步」會在你早就不想的時候繼續替你發。
- **token 不會出現在任何回應裡** —— `LinkedAccountSchema` 根本沒有能裝它的欄位。解除連結是刪除不是停用。
- **Mastodon only。** Misskey 的 API 不一樣，matters.town 是發佈 gateway，只能讀不能寫 —— 畫面直接講，不要給一顆最後一步才失敗的按鈕。

### 已知限制：降溫器只懂中文

`lexicon.ts` 是手工的中文詞表，所以英文、日文的聯邦貼文幾乎不會被降溫 —— 實測拉 158 篇進來，`softenedBy` 全是 `none`。這不是壞掉，是規則引擎的真實範圍：**它偵測不到的東西，它就不會假裝偵測到**。

熱度偵測不到 ≠ 內容安全。目前擋住非中文爛內容的是「只從 operator 指定的 hashtag 拉」這件事，不是降溫器。要真的處理多語言，那是 Gemini Flash 的工作 —— `softenerFor()` 的接口已經在那裡了。**不要**為了讓數字好看而硬塞幾個英文髒話進詞表，那只會製造「我們有在管」的錯覺。

### 出去的時候送的是降溫後的版本

`noteActivity` 送 `post.text`，不送 `originalText`。作者是請 xrend 發降溫後的版本，把降溫前的草稿 federate 出去等於推翻他的選擇。

## Gemini Flash

`apps/api/src/ai/softener.ts` 是接口。`AI_GATEWAY_BASE_URL` + `GEMINI_API_KEY` + `GEMINI_MODEL` 三個都設好，`POST /v1/soften` 帶 `useAi: true` 才會走 Cloudflare AI Gateway 打 Gemini Flash；少一個就只有 `@repo/core` 的規則引擎，`useAi` 無效、額度不動。**發文路徑從來不呼叫模型** —— 見下面〈訂閱〉。

不管接哪一個，三件事不變：

1. **模型只產出文字。** 熱度分數、change list、engine 標籤都是我們自己算的 — 不會讓模型自己說它的輸出有多平靜。
2. **不合格的改寫直接丟掉。** 空的、超過長度、比規則版還熱，就退回規則版。Fallback 是設計，不是失敗。
3. **`engine` 誠實回報實際用了哪一個。** 見 rule 8。

排序早就在手機上了：`rankCup()`（core）是純函式，語意加料走裝置上的 ONNX（spec §12）。**不要**把模型排序搬回伺服器 —— 那會讓伺服器重新知道每個人的配方，正是 spec §4.1 承諾不送的東西。

## 訂閱（幫忙付水費）（`routes/subscription.ts`、`billing/revenuecat.ts`、`ai/quota.ts`、`ai/soften-token.ts`）

唯一收費的東西是 AI 降溫，因為它是唯一每次使用都真的花錢的功能。**不賣**的清單（買曝光、繞過降溫器、解除宵夜、關掉水豚、徽章、廣告）在 `spec.md` §3.1，改之前先重讀那兩個檢查題。

**AI 降溫是一顆按鈕，不是自動的。** 即時預覽永遠是本機規則引擎。按「用 AI 再軟一次」→ `POST /v1/soften { useAi: true }` 跑模型，採用的話回 `engine: 'gemini-flash'` 加一個 `token`；發文帶 `softenToken`，伺服器驗 HMAC 後**直接採用那段字，不再呼叫一次模型**。所以預覽跟存下來的字可證明相同，而且一篇貼文最多一次模型呼叫。

- **發文路徑不呼叫模型。** 沒 token 或 token 沒驗過就是規則引擎，`softenedBy` 照實寫。token 驗不過**不是錯誤** —— 15 分鐘過期就讓人丟掉草稿不合理，假裝是 AI 版又是 rule 8。
- **token 綁 userId、原文、改寫、到期時間**（`xrend-soften-v1.<userId>.<sha256(原文)>.<sha256(改寫)>.<exp>`，用 `SESSION_SECRET`）。改寫本身放在 token 裡，所以 `CreatePostInput` 只多一個欄位。前綴是跟 session token 的 domain separation，不要拿掉。
- **「算了啦」在 token 之前。** `POST /v1/posts` 先用規則引擎算**原文**的熱度，`hot` 就 422，根本不看 token。付錢買的是改寫品質，不是通過門檻（不變式 B3，`ai-softening.test.ts` 用一個真的簽過、改寫完全平靜的 token 釘死）。
- **額度只在改寫被採用時才扣。** calm 不呼叫、gateway 掛掉、`acceptModelRewrite` 退回都不扣 —— 退回時使用者拿到的就是規則版，為那個收費是收假的錢。扣額度是一句帶 `WHERE used < limit` 的 upsert，搶最後一次的兩個請求只有一個拿得到改寫，另一個拿規則版。
- **每月 5 次，台北時間月界，沒有重設 job**：`ai_quota.period` 是 key，換月就是換一列。訂閱者不計次也不寫列。
- **沒設 Gemini 就沒有這個功能**：`useAi` 無效、`ai_quota` 一列都不寫、soften 回應沒有 `quota`（app 靠這個決定不畫按鈕）。免費額度**不**依賴 RevenueCat。

**RevenueCat 關在籠子裡**（理由在 `spec.md` §3.5）：

- **權益一律由 session 的 userId 解析。** 沒有任何 input schema 有「我是訂閱者」的欄位；`refresh` 不收 body，永遠問 session 自己的 `app_user_id`。App 拿到 session 立刻 `Purchases.logIn(userId)`，不要讓 RevenueCat 自己配匿名 id。
- **訂閱狀態的讀取是免費的。** `requireSession` 本來就每個請求讀帳號列（為了 `tokenEpoch`），`getSessionAccount()` 在同一句 `users LEFT JOIN subscriptions` 帶出來放進 `c.var.subscription`。**不要為了訂閱檢查再加一次 round trip** —— `feed-candidates-route.test.ts` 數 statement 數把它釘死。
- **存的是店家說的，給不給是讀的時候算的**（`effectiveSubscription()`）。過了 `expires_at` 就是 expired，即使 EXPIRATION webhook 從沒來；`SANDBOX` 沒設 `REVENUECAT_ALLOW_SANDBOX=true` 就是 `none`。**production 絕對不要設那個變數**，sandbox 收據不用錢。
- **Webhook 用常數時間比對 `Authorization`**（`REVENUECAT_WEBHOOK_SECRET`，裸值或 `Bearer` 都收）。缺、錯、空字串一律 401。不處理的事件（別的 entitlement、`TEST`、不認識的帳號）回 200，因為 RevenueCat 會重送非 2xx。
- **`TRANSFER` 先刪舊帳號那一列再寫新的。** `original_txn_id` 是 UNIQUE —— 反過來做就是 constraint violation，新帳號永遠拿不到、沒人用的舊帳號還掛著。舊帳號這邊沒列可搬時，改問 REST API 新的擁有者有什麼。
- **Webhook 會亂序。** upsert 只在事件時間戳不比現有的舊時才覆寫。
- **Webhook 不是唯一真相。** `POST /v1/subscription/refresh`（還原購買）直接打 REST。問不到回 502，**不要**當成「沒有訂閱」把人取消掉。REST 說某筆交易屬於這個帳號時，其他還握著它的帳號那列會被刪掉 —— 那是一個掉了 webhook 的 TRANSFER。
- **沒設 `REVENUECAT_SECRET_KEY` + `REVENUECAT_WEBHOOK_SECRET` 就整組 404**，而且沒有人有權益，即使 D1 裡還留著列。

## 資訊提醒的 OS wake（`routes/push.ts`、`push/`、`storage/push.ts`）

client-owned feed spec §15.3 的伺服器那一半。**伺服器只負責「戳一下」，不負責「提醒什麼」。**

- **`push_devices` 只存 token、userId、wake 開關、generation、時間戳和 wake 記帳**（`last_wake_slot`、`receipt_id`）。沒有杯名、加料、關鍵字，也**沒有 quiet hours 或任何作息** —— 那些只在手機上。要在這張表加一欄描述興趣或作息，是在改 spec，不是改 schema。
- **Wake 是 content-free 的。** payload 整包就是 `{ to, data: { kind: 'wake', generation }, _contentAvailable: true, priority: 'normal' }`，沒有 title／body。要不要跳通知是手機同步完自己決定。`push-wake.test.ts` 釘死整個形狀 —— 多一個 key 就紅。
- **每裝置每天最多兩次**：台北 12:00–12:59、19:00–19:59 兩個固定窗，每窗一次。**先 claim 再送**（`last_wake_slot < ?` 的 `UPDATE … RETURNING`），送失敗也算用掉那一窗 —— 丟一窗是 best effort，第三次 wake 是 spec 禁止的 polling 成本。沒送到的由下次前景同步補 Info Inbox（A14），不補一則假提醒。
- **資格是明確的帳號狀態**：wake 開著、token 沒被停用、至少一個聯邦訂閱。訪客沒有 OS alert。
- **一個 token 一列。** 換帳號註冊同一個 token 是「搬過去」並換新 generation，手機收到舊 generation 的 wake 直接丟掉。同帳號重註冊是 idempotent，generation 不變。wake 記帳跟著裝置走，換帳號不會讓同一窗被戳兩次。
- **輸入是 `strictObject`**，`FORBIDDEN_PUSH_REQUEST_FIELDS` = candidate 那份 §4.1 清單 ＋ quiet hours／時區／關鍵字／userId。
- **`DeviceNotRegistered`**（ticket 或 15 分鐘後的 receipt）→ 設 `disabled_at`，不再送；手機重新註冊才復活。
- **刪帳號時最先刪 `push_devices`**，在任何可能失敗的步驟之前。
- **`PUSH_WAKE_ENABLED` 不是 `true` 就整組 404、cron 一個 request 都不發**，跟 federation、passkey、訂閱同一套。`EXPO_PUSH_ACCESS_TOKEN` 只在 Expo 專案開了 enhanced push security 時需要。
