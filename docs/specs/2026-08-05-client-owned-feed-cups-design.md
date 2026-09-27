# Client-Owned Feed 與「杯子」設計 Spec

日期：2026-08-05
狀態：Implemented（Phase 0 的實機 gate 仍待 iPhone 11／Pixel 6a 實測，見 §12.3.0；其餘 Phase 1–8 已完成，見 §24）
範圍：Expo App、Feed API、Fediverse 探索、Client-side ML、Local 資訊匣

## 0. 摘要

xrend 的 Server 不再替個別使用者決定 Feed 排序。Server 只負責：

- 全站內容底線與 moderation；
- 宵夜模式、暴力模式、封鎖與權限；
- Fediverse 來源註冊、抓取、去重與保存；
- 用一次批次請求供應已通過全站規則的候選貼文。

Client 負責所有個人化：

- 個人避雷；
- 杯子與配方；
- ONNX 語意向量；
- 打分、排序、多樣性與換頁；
- 建議與演算法診斷（**不觀察停留**，見 §3.3）；
- Local 資訊訂閱與資訊匣。

使用者不直接調整 People／Channels／Explore 百分比。這三者仍是候選供應的資料軌，
但 UI 使用「手搖飲配方」作為唯一心智模型：

- **甜度**：推薦主動程度；
- **冰量**：篇幅與閱讀負擔；
- **加料**：最多五個明確興趣元素；
- **搖一杯**：原子套用一份新配方；
- **一杯**：一套獨立 Feed 視角。

第一版**最多兩杯**，每杯最多五顆加料。兩杯共用同一份本地候選庫與貼文向量，
不會因為多一杯而把 Server requests 或 ONNX inference 乘以二。

杯子 switcher 從 day 1 就在。上限訂在兩杯不是因為多杯是可疑的方向 —— 多杯是必須的 ——
而是兩杯已經足以讓 switcher、per-cup ranked view 與共用候選庫這三個機制被真的驗證過，
再往上放寬只是改一個常數。個人化的成本問題向來是「誰在讀這些設定」，而在這個架構下
讀的是使用者自己裝置上的模型，不是平台。

---

## 1. 已決定事項

| # | 決定 | 結果 |
|---|---|---|
| D1 | 個人化權威 | Filter、semantic match、ranking、行為推估全在 Client |
| D2 | 停留時長 | **第一版完全不觀察。** 建議只從明確的「多一點」產生 |
| D3 | 內容資料軌 | People／Channels／Explore；Fediverse 是 provenance，不是一條比例軌 |
| D4 | 控制模型 | 不使用 Ratio Mixer；使用手搖飲配方 |
| D5 | 甜度 | 控制語意擴張與探索強度，不改 Server 安全底線 |
| D6 | 冰量 | 只控制可由文字長度量出的篇幅與閱讀負擔，不假裝判斷「認真程度」 |
| D7 | 加料 | 每杯最多五顆；滿杯時必須替換，不藏無限權重 |
| D8 | 多杯 | 第一版最多兩杯；每杯是獨立 Feed 視角。switcher day 1 上線，上限之後放寬 |
| D9 | 導覽 | 底部「訂閱」改成「杯子」；首頁看 Feed，杯子頁編輯配方 |
| D10 | Fediverse UX | 搜尋呈現人物／話題／頻道；技術來源管理留在設定 |
| D11 | 通知 | 個人化選擇在本地；Local 資訊匣是權威，OS 背景提醒只做 best effort |
| D12 | 同步 | 杯子、加料、避雷、停留與向量不送到 xrend Server，也不跨裝置同步 |

### 1.1 名詞

- **Cup（杯子）**：一套具名的個人 Feed 配方與獨立顯示歷史。
- **Recipe（配方）**：甜度、冰量與最多五顆加料的集合。
- **Topping（加料）**：使用者明確確認、會影響排序的主題、人物或內容形式。
- **Avoid Rule（避雷）**：硬性排除規則；不占加料槽，也不會被排序補回。
- **Suggestion（試喝建議）**：由使用者明確按下「多一點」產生、尚未影響排序的候選加料。
- **Candidate Reservoir（候選庫）**：裝置上跨杯共用、尚可被排序的 Server 候選集合。
- **Delivery Reason（供應理由）**：Server 為何把候選交給裝置，例如 Following、
  Subscribed Source 或 Explore。它不是最終推薦理由。
- **Ranking Explanation（演算診斷）**：Client 對一則已排序貼文產生的本地解釋。
- **Info Inbox（資訊匣）**：Client 根據資訊訂閱產生的本地項目集合。

「Follower」保留給 ActivityPub 上「別人追蹤這個 xrend actor」的既有語意；
使用者主動想看的對象一律稱為「Following／追蹤中」，不能再混用。

---

## 2. 目標與非目標

### 2.1 目標

1. 使用者能看見、理解、修改及還原真正影響 Feed 的個人化狀態。
2. Client 不上傳停留資料、興趣向量、語意 embedding、杯子或避雷內容。
3. 切杯、調甜度、調冰量、換加料與查看診斷皆為零 request 操作。
4. 多杯不重複下載同一貼文，也不重複計算同一模型版本的貼文 embedding。
5. Feed 候選同步維持一次 HTTP request、零 R2 讀取、最多兩次 D1 statement，且 D1 rows read
   受 §5.4.3 的逐項預算與 source-lane 掃描上限約束。計價重點是 rows read，不是只看 query 數；
   `≤ 2 statements` 仍用來禁止 N+1，但不能拿來代替列數預算。
6. Fediverse 的 actor、tag timeline、source probe 等技術概念不出現在日常主流程。
7. 任何 ML 或背景能力失敗時，UI 誠實降級，不顯示假語意命中或假通知。
8. 保留 xrend 的反炎上、宵夜模式與防捲產品底線。

### 2.2 非目標

- Server-side 個人 embedding、個人 ranking 或停留分析。
- 依反應數、留言數、點擊率或停留時間直接最大化 engagement。
- 讓 Client 繞過全站 moderation、封鎖、宵夜模式或發文底線。
- 由手機直接、持續輪詢任意 Fediverse Server。
- 保證 App 被 force quit 後仍能準時產生內容型 local notification。
- 第一版跨裝置同步、配方分享或演算法市集。
- 第一版把 ONNX、杯數或加料數綁到付費方案。
- 第一版的圖片／影片**理解**或 media bonus。排序器不知道貼文有沒有照片，也不會因為
  有照片而加權 —— 那需要能讀圖的模型，我們沒有。
  （原本這條連「顯示」一起排除，理由是沒有媒體模型。2026-08-06 只把**顯示**那半邊做掉，
  見 §21.4：`PostSchema.images` 是純 hotlink 參照，排序完全不看它。）

---

## 3. 與現行 spec／程式的衝突

### 3.1 明確被本文件取代的部分

1. `apps/api/src/rank/recommend.ts` 目前由 Server 依 softness、freshness 排序。
   新架構中，Server 不再呼叫這個 ranker；相同的不含 engagement 原則移到 Client。
2. `packages/core/src/schemas.ts` 的 `FeedResponse.ranker` 目前只能是 `rules`。
   Candidate API 不宣稱執行 ranker，因此不再回傳這個欄位。
3. 根 `spec.md` 把「AI 排序」列為非目標。本文件明確取代這一點，但只允許
   on-device AI；它不取代既有的成本、moderation 與誠實性不變式。
4. 主 Feed 目前完全不讀 `source_subscriptions`。新 Candidate API 會把明確追蹤與
   聯邦來源作為候選供應軌，但不在 Server 端替它們打個人分數。
5. `apps/mobile/app/(tabs)/sources.tsx` 目前是獨立的 RSS-reader 式主 Tab。
   它會被杯子工坊取代；來源探索併入搜尋，技術管理移入設定。
6. `apps/mobile/app/(tabs)/index.tsx` 的「全部／話題」分頁會移除。
   話題目錄移入搜尋；首頁頂部改為輕量換杯控制。

### 3.2 必須保留的不變式

- Feed／Candidate 熱路徑零 R2 binding calls。
- Candidate 同步最多兩次 D1 查詢，不含現有 session account lookup。
- 封鎖必須在 Server D1 查詢排除，不能只靠 Client 隱藏。
- Hidden、未授權 raw posts、違反宵夜模式的貼文不能成為候選。
- 聯邦匯入仍只收 public、non-sensitive、非轉推；hot 內容仍依既有規則拒絕。
- 聯邦原文與 canonical URL 必須保留。
- Source 的全站 category 仍由人宣告、第一個註冊者決定，不由模型推測。
- 防捲水豚沒有關閉選項，App 進背景時計時停止。
- 反應數可以渲染，但任何 Client ranker 都不得讀它作為排序輸入。

### 3.3 「停留不是排序訊號」不需要新解釋 —— 第一版根本不觀察停留

現行規則禁止 dwell time 參與 ranking。第一版走得更遠：**完全不蒐集停留資料。**

這份文件的早期版本設計過一條「停留只能產生一句可拒絕的建議」的窄路。砍掉的理由有兩個，
成本不是主要那個：

1. **「概念」沒有定義。** 那條路要求「同一概念至少三次 qualifying observations」，但一篇
   貼文停留五秒之後要記下什麼概念，沒有答案 —— 需要一套概念詞彙表或關鍵字抽取器，兩個
   都不在這份 spec 裡。而那句建議（「你最近常停在咖啡貼文」）是**一個關於使用者行為的
   事實宣稱**：如果概念是模糊分群出來的，它指向的貼文可能根本不是咖啡。那就是 rule 8 講的
   那種謊，只是包裝成問句。
2. **§14.1 的「多一點」已經在做同一件事**，而且是明確的、宣稱天生為真的、不需要基礎設施的。

因此第一版沒有 viewability 引擎、沒有 scroll velocity 追蹤、沒有 observations 表、沒有
rolling median。

**已知代價**：大多數人不會主動按「多一點」，所以杯子只會從刻意設定長出來 —— 一個從不設定
的使用者，feed 會維持在初始配方。這是刻意接受的取捨，不是疏漏。

---

## 4. Server／Client 責任邊界

| 責任 | Server | Client |
|---|---:|---:|
| 發文降溫與 `too_hot` 阻擋 | ✅ | 預覽同規則 |
| 全站 heat／softness 基線 | ✅ 權威 | 只能讀取，不能逆轉 |
| 聯邦 ingest 與去重 | ✅ | — |
| 宵夜模式 | ✅ 權威 | 顯示 Server 結果 |
| 暴力模式可見性 | ✅ 權威 | 顯示狀態 |
| Report／block／hidden | ✅ 權威 | 立即移除本地副本 |
| Explicit follows／source subscriptions | ✅ 保存供應關係 | 發起與顯示 |
| Candidate lane selection | ✅ 供應 | 告知各 lane 庫存缺口 |
| 個人避雷 | — | ✅ |
| 甜度／冰量／加料 | — | ✅ |
| ONNX embedding | — | ✅ |
| 個人打分與排序 | — | ✅ |
| 停留觀察 | — | **第一版不做**（§3.3） |
| Ranking explanation | — | ✅ |
| Local 資訊匣 | — | ✅ |

### 4.1 Server 永遠不接收的資料

Candidate、search、source 與 notification API 都不得接受下列欄位：

- `cupId`、杯名或杯數；
- sweetness、ice level、toppings、avoid keywords；
- embedding、cosine similarity 或最終 score；
- dwell duration、scroll velocity、viewability；
- 「多一點／少一點」的本地回饋；
- Ranking explanation。

Server 仍然知道帳號明確建立的 following 與 source subscription，因為它必須知道
哪些遠端來源需要繼續抓、哪些作者應保留候選供應。這是 explicit acquisition state，
不是推測出的興趣模型。

---

## 5. Candidate API

### 5.1 為什麼不是新的 hybrid-feed ratio API

`following_ratio=0.7` 會讓 Server 再次參與個人配比，而且 Client hard filtering 後
最終比例仍會失真。新 API 只回答「這些是安全、可用的候選」，不承諾顯示比例。

Client 維護三個 lane 的本地庫存量，只回報缺多少筆。庫存缺口不含杯子、主題或權重，
也不會在每次調配方時改變。

### 5.2 Request

```http
POST /v1/feed/candidates
Authorization: Bearer <session-token>  # guest 必須省略整個 header
Content-Type: application/json
```

```json
{
  "cursor": {
    "following": "opaque-or-null",
    "channels": "opaque-or-null",
    "explore": "opaque-or-null",
    "policy": "opaque-or-null"
  },
  "need": {
    "following": 30,
    "channels": 30,
    "explore": 30
  },
  "exclude": ["post-id-already-in-reservoir"]
}
```

規則：

- `need` 各 lane 為 `0…40`，總和最多 90；
- `exclude` 最多 200 個 post ids。候選庫可能遠超過 200 篇，所以 `exclude` **不是正確性
  機制**，只是省頻寬：真正防重複的是三個 lane cursor，而 Client 合併時一律以 post id
  去重。看到重複不是 bug，是 exclude 沒涵蓋到 —— 不要為了「完整」把整個庫存的 id 送上去，
  那等於把你手上有什麼全部告訴 Server；
- Client 依各 delivery reason 尚未過期的 raw reservoir 庫存算 `need`；計算發生在 Cup、
  Avoid 與 semantic filtering 之前，不得依目前杯子的甜度或被過濾原因換算；
- Guest 的 Following 為空，Channels 只包含 Server presets；
- `policy` cursor 用來取得上次同步後的 hidden／deleted／block invalidations；
- Request 是 read-only，但採 POST 是因為三組 cursor、need 與 exclude 不應塞進脆弱的 URL。

### 5.3 Response

```json
{
  "candidates": [
    {
      "post": {
        "id": "…",
        "text": "…",
        "category": "food_treaty",
        "heat": { "score": 0.08, "level": "calm", "signals": [] },
        "createdAt": 1785916800000
      },
      "deliveryReasons": [
        { "kind": "following", "label": "@someone@example.social" },
        { "kind": "subscribed_source", "sourceId": "tag:example.social:%E5%92%96%E5%95%A1" }
      ]
    }
  ],
  "cursor": {
    "following": "opaque-or-null",
    "channels": "opaque-or-null",
    "explore": "opaque-or-null",
    "policy": "opaque-or-null"
  },
  "exhausted": {
    "following": false,
    "channels": false,
    "explore": false
  },
  "invalidations": {
    "postIds": ["newly-hidden-or-deleted-post-id"],
    "authorIds": ["newly-blocked-author-id"],
    "resetReservoir": false
  },
  "mode": "normal",
  "generatedAt": 1785916800000
}
```

`post` 使用既有完整 `PostSchema`；上例只節錄會參與本地排序的欄位。`heat.score` 是 Server
降溫後的全站基線；reactions／viewerReaction 仍可隨 Post 顯示，但 ranker 不得讀取。

`deliveryReasons` 描述供應路徑，不等於「為你推薦」。同一 post 若命中多軌，Server 去重
post body、保留多個 reason。Client 的診斷另外產生 topping、length、freshness 等分數。

**Invalidation 不需要一張 event log。** 這些事件已經各自帶著時間戳存在了，多開一張
`visibility_events` 等於在每一次 hide／delete／block 上多加一次寫入、再多一套 retention
sweep —— 為了一件現有 schema 已經能回答的事：

| 事件 | 來源 | 要新增什麼 |
|---|---|---|
| 隱藏 | `posts.hidden_at`（migration 0001） | `CREATE INDEX posts_hidden_at ON posts (hidden_at) WHERE hidden_at IS NOT NULL`。現有的 `posts_hidden` 建在 `id` 上，方向不對 |
| 封鎖 | `blocks.created_at`（migration 0002） | 無。PK 是 `(blocker_id, blocked_id)`，掃一個人的封鎖名單本來就是幾列 |
| 刪除 | 無 —— `deletePost` 把整列刪掉 | 一張只保留 8 天的 tombstone 表 |

Tombstone 是必要的，理由跟 CLAUDE.md 帳號刪除那節同一條：「貼文還在的『已刪除帳號』
是一句謊話」。沒有 tombstone，被刪掉的貼文會留在別人裝置的候選庫裡直到 7 天 TTL 到期 ——
同一句謊話換一個位置。表很小（只有 8 天內的刪除），寫入只發生在刪除當下，retention 掛在
現有的 `evictColdBodies()` cron 上多掃一句。

**明確否決的替代方案**：讓 Client 把「接下來要顯示的 40 個 id」送回 Server 驗證。那 40 個 id
的順序就是 Client 的 ranking 輸出，送回去等於把 §4.1 承諾不送的東西送了。cursor 方案在隱私上
是乾淨的那一個。

若 `policy` cursor 已超出 8 天 retention、全站 policy version 失配，或 invalidations 一次超過
200 筆，回 `resetReservoir=true`，Client 整批丟棄舊候選；不能截斷後假裝完整。

### 5.4 Server 查詢形狀

1. Query 1：以 CTE／`UNION ALL` 從 Following、Subscribed Sources、Explore 各取
   newest-first 的有界窗口，並取得 policy cursor 後的 global／viewer invalidations；
   同一句 SQL 套 hidden、raw、block 與 night mode 條件。
2. Query 2：一次取得去重後的 post bodies、viewer reactions 與 reaction aggregates。

#### 5.4.1 「R2 = 0」要由查詢結構保證，不是由運氣

現行 feed 的零 R2 讀取，成立的理由是**它只掃最新的窗口**：`posts_feed` index 以 id 升序
（= 時間降序）range scan，而 `posts.text` 的熱窗有 180 天，所以第一頁永遠在窗內。

新架構打破這個前提。Following 與 Subscribed Source 兩條 lane 是**沿著單一 author／
單一 source 往回翻**，一個安靜的帳號翻幾頁就出了熱窗。`resolve()`
（`apps/api/src/storage/posts.ts:281`）遇到 `text IS NULL` 就 `readBody()`，每列一次
R2 GET。現有測試 `__tests__/storage-split.test.ts:217` 正好把這件事釘死：evicted post
＝ `reads + 1`。

**修法一 —— 把熱窗變成查詢條件。** 三條 lane 的候選查詢一律加 `AND p.text IS NOT NULL`，
並補上對應的 partial index：

```sql
CREATE INDEX posts_feed_hot   ON posts (hidden_at, raw, id)  WHERE text IS NOT NULL;
CREATE INDEX posts_author_hot ON posts (author_id, id)       WHERE text IS NOT NULL;
CREATE INDEX posts_source_hot ON posts (source_id, id)       WHERE source_id IS NOT NULL AND text IS NOT NULL;
```

`evictColdBodies()` 把 `text` 設成 NULL 的那一刻，那一列就離開這幾個 index —— 語意剛好是
我們要的。Query 1 保證回來的每一列都有內文，Query 2 就永遠走不到 `readBody()`。

**修法二 —— over-fetch 整個拿掉。** 現行 `CANDIDATES_PER_PAGE = 6`
（`apps/api/src/routes/feed.ts:20`）存在的唯一理由是 **Server ranker 會丟掉候選**：
`recommend()` 排完只留 `limit` 筆。排序移到 Client 之後，Server 沒有東西要丟了。

- 保留 over-fetch：3 lanes × need 30 × 6 = **540 rows read**／sync
- 拿掉：**90 rows read**／sync

這才是 §2.1 goal 5 真正的解，也是 Client-owned ranking 對成本最大的一筆貢獻。

**修法三 —— 熱窗要說出來，跟搜尋的 `coveredSince` 同一條規則。** Response 每條 lane 帶
`coveredSince`。lane 掃到熱窗邊界就是 `exhausted: true`，不是繼續發 cursor 讓 Client 空轉。
這個值**必須是量出來的**：`evictColdBodies()` 的兩道閘（180 天／40 萬列）取先到者，
聯邦 ingest 一衝，實際窗口可能遠短於 180 天。由 eviction cron 把它實際套用的 cutoff 寫進
一列 meta，候選查詢以 scalar subquery 讀出來。

由此帶出一個要寫進 §5.5 的產品事實：**候選庫是一個窗，不是檔案庫 —— 追蹤一個人不會拿到
他兩年前的貼文。** 現在寫清楚，比之後被使用者發現好。

**已否決的替代方案**：調大 `TEXT_WINDOW_DAYS`。40 萬列那道閘才是真的煞車，它存在是因為
聯邦 ingest 的量由別人的伺服器決定而 D1 有 10 GB 硬上限。放寬窗口等於拿一個硬天花板換
一張軟帳單。

#### 5.4.2 驗收

- R2 binding calls = 0，且**由 `text IS NOT NULL` 述詞保證**，不是由「剛好在窗內」保證；
- D1 **rows read** 依下面 §5.4.3 的逐項預算（測試數 rows，不數 queries；
  `__tests__/fake-d1.ts` 有 row counter）；
- 回應最多 90 posts；
- gzip 後 response p95 ≤ 256 KiB；
- invalidations 與候選在同一 HTTP request、同一 Query 1 取得；
- 每條 lane 回報真實的 `coveredSince` 與 `exhausted`，不靜默截斷；
- 不會因單一 lane 空掉而偽造另一種 delivery reason；
- Server 不排序跨 lane 結果，response array order 不是 UI order。

#### 5.4.3 Rows-read 預算的實話（2026-08-05 實作修正）

本文件先前寫的 `rows read ≤ 各 lane need 總和 ＋ viewer blocks 列數` **是錯的**，實作時量出來
有三個問題。留下這段而不是默默改掉，因為第二個問題會再犯。

**問題一：公式漏了三筆真實成本。** 完整的帳是：

| 項目 | 列數 |
|---|---:|
| Explore 候選 | = `need.explore` |
| Source-scoped lane 候選 | 見問題二 —— **不等於 `need`** |
| covered-since meta 列 | 1 |
| 訂閱清單（source-scoped lane 用） | ≤ `MAX_SUBSCRIPTIONS` |
| Viewer blocks | = 該帳號的封鎖列數 |
| Invalidations | ≤ 201／分支 × 3 分支（201 而非 200 是為了偵測溢位） |

**問題二：只有 Explore 真的能被 `need` 界住。** Explore 是純粹的 index range scan，讀多少
就是 `need` 多少。Following 與 Channels 是 `source_id IN (subscriptions)`：SQLite（未跑
`ANALYZE`）會規劃成「掃全域 feed 直到湊滿 `need` 筆」，所以**訂閱稀疏的使用者一定讀超過
`need`**。另一種計畫（每個 source 各自 seek）需要排序來合併，更糟。兩條路都不被 `need` 界住。

**因此 source-scoped lane 改成「掃描預算」而不是「`need` 上限」**，而且短頁必須誠實：

> **一條 lane 回傳少於 `need` 但 `exhausted: false`，意思是掃描預算用完了，不是內容沒了。**

這用現有的 wire 就表達得完整，不需要新欄位 —— Client 看到短頁且未 exhausted 就知道還有，
下次帶 cursor 再要。這跟 `sources` cron 的 `summary.deferred` 是同一條規則：**安靜地只服務
前面幾個、然後讓畫面看起來像跟得上，就是假資料。**

**問題三：宵夜模式吃掉預算外的列。** `category IN (...)` 不是 index 可滿足的條件，所以
`night_snack` 下大約要掃 `4 × need` 才填得滿一頁。全分類都允許時整個條件要省略掉，
正常模式才不會被連累。

### 5.5 Following 與 Channels 的供應定義

**Following**：**第一版只收聯邦 actor。**

- 遠端 actor：使用既有的 actor source／author identity 供應（`FEDIVERSE_SOURCES` 的
  `actor` entry 已經在跑這條路徑）；
- 追蹤只是 eligibility 與 delivery reason，不是固定置頂；
- **不新增 `author_follows`，站內沒有本地追蹤關係。**

理由是產品層級的，不是工程層級的：xrend 今天完全沒有本地社交圖，而一條非對稱的追蹤關係
是每一種 engagement 動態賴以生長的基質。「不公開 follower count」擋得住第一層，「誰追蹤我」
的壓力會自己長出來 —— 在一個以反炎上為論點的產品裡，這是要刻意決定而不是順手加的東西。

工程上這也讓 Phase 1 少一塊：不需要新表、新關係、新的 D1 寫入路徑。

**站內作者要加權，用 §7.2 的 `person` topping。** 它是本地的、Server 收不到，比一條 follow
關係更符合 §4.1 的邊界。

已知的代價，寫在這裡而不是之後才發現：**沒有站內 follow，一個 xrend 使用者無法穩定看到
另一個 xrend 使用者的貼文，只能經由 Explore。** 若站內確實長出人際關係，follow 遲早要有，
屆時的成本是回頭修改 Candidate API 的 lane 定義。

同一遠端 actor／tag 的抓取工作依 canonical source 全站共用；多一杯、多一位訂閱者或同一杯
重複命中都只增加 relation／delivery reason，不建立另一個 polling job。

**Channels**：

- 使用者明確訂閱的 Fediverse tag sources；
- Server operator presets；
- 本地語意 topping 不會送到 Server，因此不會建立專屬 Server lane，會在 Explore
  candidates 上由 Client semantic match。

**Explore**：

- 所有已通過 Server 全站底線的可見 posts；
- 仍受 block、hidden、raw、night mode 限制。

### 5.6 為「裝置自己拉取」留門，但第一版不實作

聯邦內容有兩種拉法：

- **A（第一版）**：抓取留在 Server cron，但「拉什麼」100% 由使用者宣告，「留什麼」100%
  在本地。同一個 canonical source 不管幾個人訂都只 poll 一次，dedupe、HTTP Signature、
  ingest policy 都共用。
- **B（未來的離線模式）**：裝置直接向 Fediverse 伺服器拉取。它唯一真正贏的地方，是能拿掉
  §4.1 那個例外 —— 連訂閱清單都不讓 Server 知道。代價是 N 台裝置 × M 個來源直接敲別人的
  站（`matters.town` 擋連續請求擋得兇）、沒有跨裝置共用的 dedupe（Matters 的 `Article` ＋
  companion `Note` 去重跨輪靠 `fediverse/urls/` marker，各自拉就沒有共用狀態）、要在裝置上
  重做一次 ingest policy、耗電，而且使用者的 IP 會直接暴露給每一台訂閱的伺服器。

**第一版做 A。** 但有兩件事現在做對，之後轉 B 就是換掉候選來源而不是重寫 pipeline：

1. **Ingest policy 搬進 `packages/core`** —— public／non-sensitive／非轉推／有 CW 就跳過／
   hot 拒收，目前在 `apps/api/src/fediverse/`。搬過去之後，未來裝置端的 fetcher 跑的是
   同一份函式，跟降溫器現在的處境一樣。
2. **Candidate API 的 response shape 必須等於「一個本地 fetcher 會產出的東西」** ——
   不夾帶任何只有 Server 算得出來的欄位。

這一節是設計背書，不是第一版工作項目。

## 6. Client 候選庫與 request budget

### 6.1 一份候選庫，多杯共用

裝置先建立 `localProfileKey`：登入時由 account id 形成，guest 使用只存在本機的 install id。
除模型 artifact 外，所有演算法狀態都以這個 key 隔離：

- **guest → account 是唯一允許的搬移方向**，見下面 §6.1.1；
- **account ↔ account 永遠不搬**；
- 登出或換帳號後，前一個 namespace 不可被新 profile render、search 或 notification 讀到；
- 同一 account 回到同一裝置時可讀回自己的 namespace；
- account deletion 必須同時刪除目前裝置的該 namespace；
- 「重置我的演算法」只重置目前 profile。

#### 6.1.1 訪客註冊時把配方帶進帳號

「先看看」（`libs/auth/use-guest.ts`）是真實入口，訪客進得了 tabs 也調得了杯子。如果註冊的
那一刻把他調好的東西丟掉，等於「先看看，然後重來一次」—— 在他決定留下來的瞬間懲罰他。

**搬什麼**：只搬**使用者宣告的狀態** —— Cups、Toppings、Avoid Rules、Info Subscriptions。

**不搬什麼**：Candidate Reservoir、embeddings、shown／dismissed history、cursors。理由不是
成本，是誠實：候選帶著 delivery reasons，而訪客的 Following 是空的、Channels 只有 Server
presets。把那些 reason 帶進一個有自己訂閱關係的帳號，卡片上的「來自：你追蹤的人」就會指向
一段不存在的關係。重新同步一次就好，那只是一個 request。

**三個條件，缺一不可**：

1. **目標 namespace 必須是空的** —— 這台裝置、這個帳號的第一次登入。帳號已經有杯子就不搬，
   否則是拿訪客的東西蓋掉真的；
2. **單向、一次性** —— 搬完刪掉 guest namespace，不是複製。不留一份可以再搬第二次的來源；
3. **明確且可見** —— 登入時一張 sheet 列出**具體會被帶走的內容**（「日常杯：咖啡、貓」），
   由使用者按下去才搬。

第三條不是禮貌，是防共用裝置：家裡的平板上若有別人用訪客模式調過配方，後來登入的人看到
「咖啡、貓」而自己根本沒調過，就知道不要按。靜默合併會把前一個人的興趣交給不是他的人。

每個 local profile 保存一份 Candidate Reservoir：

- **深度由時間窗決定，不由 post 數決定**：保留最近 **48 小時**的候選。`2000` 只是儲存硬
  上限，正常情況下碰不到；
- 這樣庫存自動跟著訂閱量縮放 —— 訂得多的人存得多，訂得少的人不會囤一堆排不出來的舊文。
  固定篇數做不到這件事，因為到貨速率由使用者訂了幾個聯邦來源決定，我們事先不知道；
- 深庫存是 SQLite 而不是 MMKV 承接候選庫的理由（見 §13.1）；
- 最長保存 7 天（外圈保險，時間窗才是主控）；
- 相同 post id 只存一份 body 與 embedding；
- 每杯只保存自己的 shown／dismissed／ranked view；
- 刪杯不刪共用 candidates 或 embeddings；
- 清除 App cache 才清 Candidate Reservoir 與 embedding cache。

### 6.2 何時 request

- App cold start：先同步讀該杯的 MMKV viewport（§13.1），第一 frame 不等待 SQLite、
  模型或網路；首屏後才載入 Candidate Reservoir。viewport **不需要驗證** —— SQLite 裡
  沒有一份跟它競爭的排序結果，它只會被下一次 sync 的 invalidations 就地 patch；
- 進前景：距上次成功同步超過 5 分鐘才背景同步；
- Pull to refresh：強制一次同步；
- 換杯：0 requests；
- 編輯／套用配方：0 requests；
- active cup 尚未 shown、仍在 48 小時窗內的 **raw** candidates 少於 **40**（約兩屏）：
  允許一次 refill。

  **這個門檻必須算在 hard filtering 之前**，跟 §5.2 的 `need` 同一個理由：門檻若改成
  「過完避雷之後還剩幾篇」，同步的**時機**就會直接反映你的避雷濾掉了多少 —— 那是把
  §4.1 承諾不送的東西，用發請求的節奏送出去。
- refill 後經 hard filters 仍不足 20：停止，不做第二次 waterfall request。這條跟庫存深度
  無關，它防的是瀑布式請求。

代價要說清楚：庫存充足但避雷濾掉九成的使用者**不會**因此多發請求，他會看到
「這杯今天比較淡」。這是刻意選擇讓畫面誠實、而不是讓請求節奏洩漏配方。

若 refill 後仍不足，畫面顯示「這杯今天比較淡」，並提供「調整配方」；
不能偷偷放寬 hard avoids、Server rules 或 sweetness=0 的 Explore 限制。

Server 仍會看見 request 時間、總量與各 lane 的 raw 庫存缺口；這是供應 API 無法消除的
metadata。固定 low-water thresholds、配方變更零 request、以及不按 filter reason 改 `need`
用來降低推回個人偏好的可能性，不能宣稱網路 metadata 也完全隱形。

### 6.3 Cursor 與 refresh

- 三個 lane 各有獨立 opaque cursor，另有一個 policy invalidation cursor；
- Refresh 取得 cursor 之前的新內容，不把舊 cursor 倒退；
- Pagination 與 refresh 以 generation id 隔離，舊 request 不可拼進新 reservoir；
- foreground、background notification 與 pull-to-refresh 共用每個 profile 的 single-flight sync；
  套 invalidations、合併 candidates 與前進 cursors 必須在同一 SQLite transaction 完成；
- response 回來時若 active `localProfileKey` 已改變，丟棄整個 response，不寫進新 profile；
- 每次成功 response 先套 post／author invalidations，再合併新 candidates；
- `resetReservoir=true` 時清候選、首屏 snapshot、embeddings 與各杯 ranked view，再以同一
  response 的新 candidates 起庫；
- mode 從 `normal` 變 `night_snack` 時，立即移除不符合的新舊候選並重抓；
- 尚未連線時也用 shared `feedModeAt` 做 default-deny 的本地切換：進宵夜時可先移除非食物，
  但離開宵夜不能靠 Client 自行恢復 Server 從未交付的內容；
- block/report/delete 成功時，立即從 reservoir、所有杯子的 view 與資訊匣移除。

裝置離線時不可能得知 Server 在上次同步後才發生的 moderation。產品承諾是：內容只在
通過 Server eligibility 後交付，且下一次成功同步以 invalidations 收回本地副本；不能宣稱
離線 cache 能即時反映尚未收到的 Server 事件。

---

## 7. 杯子與配方資料模型

### 7.1 Cup

```ts
interface Cup {
  id: string;
  name: string;
  order: number;
  sweetness: 0 | 25 | 50 | 75 | 100;
  ice: 'extra' | 'normal' | 'less' | 'none';
  toppings: Topping[]; // max 5
  revision: number;
  createdAt: number;
  updatedAt: number;
}
```

不變式：

- 第一杯預設名為「日常杯」；預設甜度 50、正常冰、零顆假興趣；
- 至少保留一杯；
- **最多兩杯**（switcher 從 day 1 存在；上限是常數，放寬不需要改架構）；
- 杯名 trim 後 1–12 個 Unicode grapheme；
- `order` 必須連續且唯一；
- 每次成功「搖一杯」才增加 revision；
- 同一輸入與 revision 必須產生可重現排序。

### 7.2 Topping

```ts
interface Topping {
  id: string;
  kind: 'semantic' | 'person' | 'format';
  label: string;
  strength: 'light' | 'normal' | 'extra';
  target: string;
  createdBy: 'user' | 'accepted_suggestion';
}
```

- `semantic`：自由文字、現有話題或 Fediverse tag 的語意概念；
- `person`：對已追蹤作者額外加權，不取代 following；
- `format`：第一版 `target` 只允許 `short_text`、`long_text`、`has_emoji`；
- semantic target 做 trim＋Unicode NFKC＋case fold，長度 1–64 graphemes；person target
  使用 canonical local author／remote actor id，不把 display label 當 identity；
- 同杯的 `(kind, normalized target)` 唯一；重複加入時開啟既有球，不多占一格；
- label 由已確認 target／identity 產生，長度最多 24 graphemes；完整值仍可在 sheet 讀取；
- 一杯最多五顆；
- 第六顆必須走 replace flow，明確指出會換掉哪顆；
- Server 不收到 topping target 或 strength。

### 7.3 Avoid Rule

```ts
interface AvoidRule {
  id: string;
  kind: 'keyword' | 'semantic' | 'author' | 'source';
  target: string;
  createdAt: number;
}
```

第一版 Avoid Rules 為裝置全域，套用所有杯子：

- keyword／semantic target 使用和 Topping 相同的 normalization 與 1–64 grapheme 上限；
- author／source 使用 canonical id；同 kind＋normalized target 只存一條；
- 「拿掉加料」只回到中性，不等於避雷；
- 「避雷」是 hard filter，排序不能補回；
- UI 必須在執行前顯示作用範圍是「所有杯子」；
- semantic avoid 依本地模型判斷；模型不可用時只執行 keyword／author／source，
  並在設定頁標示 semantic rules 暫停，不能假裝已過濾。

### 7.4 Suggestion

**沒有 pending suggestion 物件，也沒有背景累積的建議狀態。** 建議是在使用者對某一篇貼文
按下「多一點」的當下，由那篇貼文即時算出來的 1–3 個可加元素（§14.1）。

- 候選元素只能來自那篇貼文**真的帶有的東西**：它的 `topics`、它的作者、它的長度形式，
  以及（模型 ready 時）它的語意鄰近概念。不從行為歷史推測；
- 已經是這杯的 topping、或在 avoid 裡的，不出現在選項中；
- 使用者選了才建立 topping，選了才 revision + 1；
- 沒選就關掉，不留下任何狀態；
- 最近婉拒過的 normalized target 30 天內不排在選項最前面（只存 hash）。接受時若已五顆，
  必須走 §7.2 的替換流程。

這樣「建議」沒有任何隱藏的累積器 —— 螢幕上出現的每一個選項，都能指回產生它的那一篇貼文。

### 7.5 Info Subscription

```ts
interface InfoSubscription {
  cupId: string;
  toppingId: string;
  osAlertEnabled: boolean;
  createdAt: number;
}
```

- `(cupId, toppingId)` 唯一；只有仍存在於該杯的 topping 能建立；
- 它不參與 ranking，也不增加 Cup revision；
- 移除 topping 或刪杯時 cascade delete；
- `osAlertEnabled` 只代表使用者意圖，實際權限仍以 OS permission state 為準。

---

## 8. 配方 UX

### 8.1 Editor 畫面結構

主畫面只露出三種決定，維持「一杯」而不是工程 dashboard：

1. 頂部是杯名與最多兩杯的 switcher；
2. 中央杯體顯示 0–5 顆有文字 label 的加料球；空位只留一個清楚的「加料」入口；
3. 杯體下方依序是甜度五段、冰量四段與一行配方摘要；
4. 再下方是 3–5 篇來自真實 local reservoir 的 draft preview；沒有資料就顯示 loading／
   empty／error，不放假貼文；
5. 底部 sticky action 是唯一的「搖一杯」。

點一顆球開啟 element sheet，可調 `light／normal／extra`、資訊提醒或移除。球的排序不影響
rank，第一版不提供無意義的 drag reorder；球的尺寸可做次要視覺回饋，但 label 與 strength
文字才是權威，不能要求使用者從大小猜權重。

「加料」先搜尋本地人物／話題／頻道與最近貼文；只有使用者 submit 遠端查詢時才 request。
Advanced score、model status、Avoid 管理放在 disclosure／設定，不和三個主控制同層。

### 8.2 甜度：推薦主動程度

第一版 schema 與 UI 都只接受五個手搖飲級距：

| 顯示 | 值 | 行為 |
|---|---:|---|
| 無糖 | 0 | 只看明確 Following 與 exact subscribed channels；不放純 Explore |
| 微糖 | 25 | 少量保守語意鄰近與新作者 |
| 半糖 | 50 | Following、Channels、Explore 均衡競爭 |
| 少糖 | 75 | 提高語意擴張與陌生作者機會 |
| 全糖 | 100 | discovery-heavy，但仍受所有 Server／hard filter 底線限制 |

不提供假精準的連續百分比 slider；主畫面始終顯示人話摘要，不能只顯示數字。

### 8.3 冰量：篇幅與閱讀負擔

| 顯示 | 排序影響 |
|---|---|
| 多冰 | 強烈偏短、容易掃過的內容 |
| 正常冰 | 混合長短內容 |
| 少冰 | 降低長文 penalty |
| 去冰 | 取消長文 penalty，讓長篇和短篇按其他配方條件競爭 |

冰量不會：

- 改變 Server 的降溫結果；
- 讓 hot／hidden／blocked 內容回來；
- 關閉宵夜模式；
- 關閉水豚。

### 8.4 配方摘要

每杯以一句由真實 active settings 生成的摘要呈現，例如：

> 熟人多一點、咖啡加料、正常冰、探索半糖。

摘要只能由 recipe fields 組合，不得使用「懂你」、「你喜歡」等未經確認的宣稱。

### 8.5 編輯與「搖一杯」

1. 進入杯子頁時，active recipe 複製為 draft；
2. 所有控制先改 draft，active Feed 不閃動；
3. 預覽只重排本地 reservoir，不發 request；
4. 按「搖一杯」後先驗證 2 杯／5 加料／字串與 schema；
5. 一次原子寫入 active recipe，revision + 1；
6. 所有該杯尚未顯示的候選重新排序；已顯示 history 不倒帶；
7. 成功才播放動畫與 success haptic；失敗保留舊 active recipe。

未套用 draft 在 App background／process death 後可恢復；離開 editor 時若有變更，
提供「搖好」與「不要這次調整」，不能靜默丟失或靜默套用。

### 8.6 手搖動畫

目的：表達「draft 已成為 active recipe」，不是等待 Server 或裝飾 loading。

- 總 perceptual duration 350–500ms；
- 先以短 anticipation 往反方向蓄力；
- 杯子以 transform 做兩到三次左右 translate＋rotate；
- 配料有短 follow-through，再以低 bounce spring settle；
- 只 animate transform／opacity；
- 動畫開始前 recipe 已寫入，動畫失敗不能回滾資料；
- 快速重複觸發時可 interrupt／retarget，不排隊播放；
- Reduced Motion 改為 150ms crossfade＋文字「已搖好」；
- 一般單篇 feedback 不播放完整手搖動畫。

---

## 9. 導覽與資訊架構

### 9.1 Bottom navigation

新順序：

1. 首頁
2. 搜尋
3. 杯子
4. 設定
5. 既有 Compose FAB（不是 Tab）

`sources` 不再是 bottom tab。底部仍只有四個 destinations，不增加通知 Tab。

### 9.2 首頁

- 只負責顯示目前 active cup 的 Feed；
- Header 有 compact cup switcher，可左右滑或點名稱換杯；
- 切杯保留每杯 scroll／shown history；
- 換杯不 request、不重新 embed；
- 「全部／話題」pager 移除；
- Header 右側放 Info Inbox 入口與本地未讀 badge。

### 9.3 杯子頁

- 上方顯示最多兩杯與 `＋`；
- 選杯後進入該杯配方 editor；
- 支援新增、改名、排序、刪除；
- 刪 active cup 後切到排序最近的一杯；
- 只剩一杯時沒有刪除動作；
- 兩杯已滿時 `＋` 顯示「最多兩杯」，並提供管理現有杯子，不引導付費。

### 9.4 設定

新增「Fediverse 來源」進階頁，承接現有來源管理能力：

- registered sources 與 presets；
- tag／actor／host 技術資訊；
- last run、last imported、last problem；
- unsubscribe；
- FediDB server directory；
- 清楚說明 `auth_required`、unsupported、empty。

這個頁面是診斷與管理，不是日常探索入口。

---

## 10. 搜尋與 Fediverse 抽象

### 10.1 使用者看到的類型

搜尋只使用四種產品語言：

- 人物
- 話題
- 頻道
- 貼文

`actor source` 顯示為人物；`tag source` 顯示為頻道；ActivityPub、outbox、
timeline preview 與 FediDB provider 只在進階詳情出現。

### 10.2 搜尋流程

1. 輸入時先搜尋本地 Candidate Reservoir 與已知 topics，零 request；
2. 使用者 submit 後才打一個 Server search request；
3. Server response 合併 posts、topics、已知 sources；
4. 貼文作者可在 Client 去重為人物 suggestions；
5. 貼上 `@user@host`、profile URL、`#tag@host` 或 host 時顯示可解析卡片；
6. 只有按「追蹤／加入頻道」才執行 source probe；
7. Probe 失敗保留真實 problem，不建立永遠空白的 subscription。

這會取代現行每次 debounce 都打 `/v1/search` 的行為。遠端搜尋不在每個 keystroke 發生。

### 10.3 加入動作

- 人物 → `追蹤`，註冊／訂閱該聯邦 actor source，加入 People supply；可再選「加料到這杯」
  取得額外 boost。第一版沒有站內追蹤（§5.5），所以「人物」一律是聯邦 actor；
- 已知話題 → `加料到這杯`，只建立本地 semantic topping；
- Fediverse tag channel → Server 註冊／訂閱來源，再選擇是否加料到目前杯；
- 自由文字 → `把「X」當成加料`，只在本地建立 embedding；
- 第六顆加料一律先選替換對象。

移除杯內 topping 不自動 unsubscribe Server source。Server source subscription 是帳號層的
acquisition state，可能仍被另一台裝置或另一個操作使用；使用者要在設定的來源管理頁
明確 unsubscribe。設定頁可標示「目前這台裝置沒有杯子使用此來源」，協助節省 polling。

---

## 11. 本地 Pipeline

### 11.1 Stage 0：Server eligibility

Candidate 在進入裝置以前已通過：

- hidden／report；
- block；
- raw visibility；
- night mode；
- federation import policy；
- Server 全站降溫與分類。

Client 不重寫這些規則，也不能補回 Server 沒給的內容。

### 11.2 Stage 1：Hard filtering

依序套用：

1. global author/source avoids；
2. exact keyword avoids；
3. semantic avoids（模型 ready 時）；
4. 已刪除／已封鎖／已 dismissed；
5. sweetness=0 時移除只有 Explore reason、又沒有 exact channel/following reason 的候選。

每一個被丟棄的候選保存本地 reason code，供 debug；不保存完整敏感 log 超過 retention。

### 11.3 Stage 2：Embedding

- ONNX 輸入是 Server 已降溫後的 `post.text`；
- Federated `originalText` 不拿來個人化，避免使用者看到的內容與模型判斷不同；
- 每個 `(postId, modelVersion)` 只計算一次；
- 每個 semantic topping／avoid 在建立或模型升版時計算一次；
- cosine similarity 只作相對排序，不把固定絕對 threshold 當成跨模型真理；
- batch 在非 UI thread 執行，分段讓出資源；
- Feed first paint 永遠先用 cache／rules fallback，不等待模型 load。

### 11.4 Stage 3：Scoring

第一版 score 由下列可解釋項目組成：

```text
score = freshness
      + softness(1 - post.heat.score)
      + exploreAffinity(sweetness)
      + semanticToppingMatches(recipe, sweetness)
      + personAndFormatToppings
      - lengthPenalty(ice)
```

限制：

- reactions、reply count、global popularity、dwell 不得成為 input；
- 明確加入的 semantic topping 在所有甜度都有效；無糖只排除 pure Explore，不能讓使用者
  已加入的 topping 在 Following／Channels 候選上失效；
- sweetness 調整 Explore 候選的 affinity，以及 semantic neighborhood 從 exact 到鄰近概念的
  擴張寬度；它不建立隱藏興趣；
- ice 只調整內容份量相關 contribution；
- Server `post.heat.score` 可以固定轉成 softness contribution，但 Client 不能改寫它或逆轉
  Server policy；
- **`freshness` 的半衰期是 24 小時**，不是 Server ranker 的 6 小時
  （`apps/api/src/rank/recommend.ts:51`）。這是刻意配合 §6.1 的 48 小時候選窗：
  半衰期取窗長的一半，窗口邊緣的貼文仍保有 25% 的新鮮度權重，**整個庫存都真的排得出來**。
  6 小時半衰期配 48 小時窗，等於存了一堆永遠浮不上來的死重量。
  xrend 本來就宣稱「這裡沒有新聞」，慢衰減不是妥協；
- 同分以 createdAt、post id 作穩定 tie-break；
- score coefficients 有 `scoringVersion`，升版清除 ranked views，不清 recipe。半衰期是其中
  一個 coefficient，調它要跟著升版。

### 11.5 Stage 4：Arrangement

從 score-sorted candidates 做 deterministic greedy arrangement：

- 不連續兩篇同作者；
- 最多連續兩篇同 category；
- 最多連續兩篇同 delivery source；
- 約束無解時逐條放寬，不能整組放棄；
- hard filters 永不放寬。

這保留現行 `recommend.ts` 的多樣性精神，但執行位置移到 Client。

---

## 12. ONNX 模型 contract 與 prototype gate

### 12.1 Runtime

使用 `onnxruntime-react-native` 的 native Android／iOS runtime。App 本來就因 MMKV／Nitro
需要 native build，因此不支援 Expo Go 不是新增的產品限制。

初始 benchmark 模型為 `BAAI/bge-small-zh-v1.5`：24M parameters、MIT license、
以中文 embedding 為主。它只是第一個 prototype candidate，不因寫進 spec 就自動通過。

第一版通過 gate 的 artifact 隨 App bundle 發布，不在 runtime 向 xrend 或第三方模型站下載；
model 升版跟 App update 走。首次使用若 runtime 需要檔案路徑，可從 bundled asset 複製到
持久目錄並驗 checksum，原始 bundle 必須能離線復原。

### 12.2 Artifact contract

通過的 artifact 必須包含：

- ONNX／ORT model；
- tokenizer vocabulary 與 normalization config；
- model version、SHA-256、embedding dimension；
- 固定輸入 truncation 規則；
- 量化與 export script；
- license 與 attribution；
- 一組 checked-in 中文 golden fixtures。

Golden fixtures 以繁體中文為主，並涵蓋簡體、常見中英混寫、hashtag、emoji 與極短貼文。
未被 fixtures 覆蓋的語言不顯示精準的「語意命中」宣稱，只使用 rules／exact signals。

### 12.3 Gate

在進入正式 UI implementation 前，prototype 必須至少在 iPhone 11 與 Pixel 6a 實機通過；
若實際 deployment target 支援更慢的裝置，改以最慢支援裝置作 gate：

| 指標 | 門檻 |
|---|---:|
| model＋tokenizer 安裝大小 | ≤ 35 MiB |
| runtime＋artifact 的增量 compressed app download | ≤ 45 MiB（見 §12.3.1 第 3 點：reduced-ops build 是預設手段，不是補救） |
| cold session create p95 | ≤ 2 s；期間 rules fallback 可用 |
| embedding p95 — **真實負載** | ≤ 75 ms，對 golden fixture corpus 的長度分布取樣 |
| embedding — **最壞情況** | ≤ 200 ms @ 恰好 420 字（`POST_MAX_LENGTH`） |
| 60 篇背景 batch | ≤ 4 s wall time（＝ 66.7 ms/篇，**必須靠批次攤提**，不是跑 60 次單篇） |
| inference peak additional RSS | ≤ 150 MiB |
| golden pairwise preference agreement | **95% CI 下界 ≥ 75%**，至少 200 組正負例平衡的 checked-in 中文 pairs，**其中至少 60 組是 hard negatives** |
| 背景 batch 耗電增量 | 必須量出並記錄；第一版不設硬門檻，但不得省略 |
| inference 對 JS/UI | 不得造成可見長幀或阻塞 scroll |

**這個 gate 是 blocking 的，而且是 day 1 的工作。** 語意加料是杯子的主體，不是三種 topping
kind 裡可有可無的一種 —— 一個只能做關鍵字比對的「加料」會讓整個杯子 UI 的前提垮掉，
所以先確定它是真的語意，才開始畫杯子。§20 的 Phase 0 因此會擋住依賴模型的 Phase 2 工作
與正式 UI；不依賴模型、而且 plan B 仍需要的 Phase 1 Server candidate supply 可以並行。

若初始模型未通過，依同一 contract 換較小模型或 reduced runtime build；不能降低 UI 誠實性
或偷偷把 inference 搬到 Server。

**如果最後沒有任何模型通過，第一版的產品是這個** —— 現在寫下來，不要到時候臨時決定：

- 兩杯、rules ranker、`person` 與 `format` 加料照常運作；
- `semantic` 加料在設定頁明確顯示「未啟用」，不是安靜地退化成關鍵字比對；
- semantic avoid 同樣暫停並標示（§7.3 已有這條）；
- 診斷卡片只顯示 exact keyword、topic、author、freshness、softness，不出現「語意命中」。

這仍然是一個完整、誠實的產品，但它是 plan B，不是預設路線。正式版本無論如何都保留
rules fallback，處理模型尚未 ready、artifact 損壞或 runtime failure。

ONNX Runtime 官方建議實測 binary size、model size、latency 與 power，並指出 INT8 quantization
通常可把 FP32 weights 約縮小四倍；實際速度仍依硬體而異，因此這裡使用 gate 而非紙上假設。

#### 12.3.0 實測進度（2026-08-05）

Export ／ INT8 quantization 跑通了（pinned revision `7999e1d`，Python 3.11.14 ＋
`requirements.lock` 的釘死版本）。**目前只有一列是真的判完的**：

| 指標 | 實測 | 判定 |
|---|---:|---|
| model＋tokenizer 安裝大小 | **23.03 MiB**（`model.int8.onnx` 22.93 MiB ＋ `vocab.txt` ＋ config） | ✅ 對 35 MiB 預算，餘裕約 12 MiB |
| golden pairwise agreement | **0.97 @ n=100**，Wilson 95% CI 下界 ≈ **91.5%** | ⚠️ 桌面參考實作通過；**尚未在裝置上以 TS tokenizer ＋ mobile ORT 複現** |
| 其餘所有列 | — | ⏳ 需要實機 |

兩個必須說清楚的限制：

1. **0.97 是桌面 Python 參考實作算的，不是裝置上算的。** 裝置端走的是 TS tokenizer ＋
   mobile ORT，只要 tokenizer 有分歧，這個數字就不代表使用者會拿到的東西 ——
   `tokenizer-parity.test.ts` 存在就是為了先擋住這件事。**在 parity 綠掉之前，不可以宣稱
   這一列通過。**
2. **安裝大小那一列是唯一與裝置無關的**，所以它現在是真的判完了。**增量下載那一列（45 MiB）
   仍未判定** —— 吃掉預算的是 runtime binary 而不是模型，見下面第 3 點。

3. **0.97 這個數字不能照字面讀 —— 現有 golden pairs 的負例是跨領域的。** 實際檢查
   `fixtures/golden-pairs.json`：

   | anchor | positive | negative |
   |---|---|---|
   | 手沖咖啡 | 磨豆、細口壺、果香 | 天文講座土星環 |
   | 雨天散步 | 撐傘走過濕亮巷子 | 電腦記憶體升級 |
   | 領養貓咪 | 收容所小橘貓找到家 | 高鐵早鳥票開賣 |

   任何堪用的 embedding 都會全對。**這組 fixtures 證明的是「模型沒壞」，不是「模型分得出
   手沖咖啡與便利商店咖啡」** —— 而後者才是 `semantic` 加料實際要做的事。在補上
   hard negatives（同領域、語意相近但不該匹配）之前，這一列不能當作加料可行的證據。

Export 過程中 ONNX Runtime 提出的 `Please consider to run pre-processing before quantization`
是標準建議（量化前先做 symbolic shape inference ／ graph optimization）。第一版沒做也過了
大小門檻；**如果實機延遲卡關，這是第一個該拉的槓桿**，比換模型便宜得多。

#### 12.3.1 這張表本身的檢討（2026-08-05）

Gate 要能判生死，門檻就得自己先站得住。四個問題：

**1. 延遲那一列沒有定義輸入分布 —— 現況下它判不出生死。**
「單篇 420 字內 embedding p95 ≤ 75 ms」的 p95 是對什麼取的？中文 BERT tokenizer 大致
一字一 token，`POST_MAX_LENGTH` 是 420，所以最壞情況逼近模型 512 的位置上限；但真實貼文
絕大多數遠短於 420 字，對真實長度分布取 p95 會輕鬆過關。同一句話可以得到兩個相反的結論。

**改成兩列**：`p95 over golden fixture corpus`（代表真實負載）與 `worst case @ 420 chars`
（代表上限），兩個都要報。

**2. 樣本數的問題已經被實測繞過，但換成了一個更棘手的問題：fixture 難度。**

原本的疑慮是：n=100、p̂=0.80 時 binomial 95% CI 約 ±7.8pp，剛好量到 80% 跟真實只有 72% 的
模型分不開。判準因此改成「95% CI 下界 ≥ 75%」而不是「點估計 ≥ 80%」。

實測拿到 **0.97 @ n=100**（CI 下界 ≈ 91.5%），離門檻夠遠，所以**在這個結果下 n=100 已經
足以判定** —— 那個顧慮只在觀測值落在 80% 附近時才會咬人。

但 0.97 本身是個警訊：**在鑑別任務上 97% 通常代表負例太好認。** 一組「貓的貼文 vs 政治
貼文」的 pairs，任何堪用的 embedding 都會全對，它證明不了模型分得出「手沖咖啡」和
「便利商店咖啡」—— 而後者才是加料真正要做的事。

所以門檻裡新增的是**難度要求而不是數量要求**：至少 60 組 hard negatives（同領域、
語意相近但不該匹配）。**一個 100% 通過的 golden set，比一個 80% 通過的更值得懷疑。**

**3. 最可能失敗的是 runtime，不是模型 —— 而且要現在就準備好對策。**
`onnxruntime-react-native@1.24.3` 的 podspec 依賴 **`onnxruntime-c`（完整版）**，不是
reduced-ops 的 mobile build；npm 套件只有 276 KB，native binary 是 build 時抓的，所以
「安裝大小」在原本的估算裡是被低估的。24M 參數 INT8 後模型約 24–30 MB，對 35 MiB 的
model 預算還算寬；真正吃掉 45 MiB 增量下載預算的是 runtime 本身，iOS ＋ Android 多 ABI
會疊上去。

§12.3 已經寫了「換 reduced runtime build」當補救，但那不是事後選項：**reduced-ops build
需要用實際模型產生 ops config，那本身就是 Phase 0 的交付物。** 一開始就做，不要等超標了
才回頭補。

**4. batch 目標隱含「批次一定有攤提效益」。**
60 篇 ≤ 4 s 等於每篇 66.7 ms，比單篇 p95 的 75 ms 還快 —— 只有在批次真的攤提得到張量
利用率時才成立。這是對的設計方向，但要寫出來，免得有人用「跑 60 次單篇」去實作然後
發現永遠過不了。

**5. 少一列：耗電。** ONNX Runtime 官方明確建議量 power，而這張表沒有。一個以「你滑夠久
了，去喝水」為論點的 App，在背景燒電跑 embedding 是主題性的矛盾。補一列：背景 batch 的
每小時耗電增量必須被量出來並記錄，即使第一版不設硬門檻。

---

## 13. 本地儲存與隱私

### 13.1 儲存分工

**MMKV `xrend.prefs`**：

- 以 `localProfileKey` 分區的 Cup definitions 與 active cup id；
- 以 `localProfileKey` 分區的 global Avoid Rules；
- OS notification permission mirror，以及以 `localProfileKey` 分區的 quiet／wake preference；
- model／scoring version metadata。

**MMKV `xrend.cache`**：

- recipe edit drafts；
- 可重建的預覽排序。

**MMKV `xrend.viewport`**：

- 每杯一份「目前這一屏」：最多 20 篇的 id ＋ body，以 `localProfileKey` 與 `cupId` 分區。

#### 分工原則：MMKV 是視窗，SQLite 是庫存 —— 兩邊不存同一件事

這一節是整個 Client 架構最容易做錯的地方，所以把它寫成一條規則：**兩層儲存必須語意上
不重疊。** 一份「首屏 render snapshot」如果 key 由 `(profile, cupId, revision,
scoringVersion, modelVersion)` 五個東西組成、SQLite ready 之後還要回頭重新驗證，那它就是
快取的快取 —— 五個 key component 任何一個變了都要對帳，而會對帳的東西就會漂。

正確的切法是按「這是什麼」而不是「哪個比較快」：

| | 存什麼 | 為什麼在這裡 |
|---|---|---|
| MMKV `prefs` | 杯子、配方、避雷、active cup、model／scoring version、通知偏好 | 使用者宣告的東西。first paint 要同步讀，只在使用者動作時寫。**這是真相，不是快取** |
| MMKV `cache` | recipe draft、預覽排序 | 丟了不心疼 |
| MMKV `viewport` | 目前這一屏的 ~20 篇 | 「你剛剛在看哪裡」。同步、小，冷啟動第一幀直接是它 |
| SQLite `xrend.algorithm.db` | 候選庫、embedding、shown／dismissed、inbox、cursors | 會長大、要 retention／LRU、要 range query、要 transaction |

Viewport 不是 snapshot：**SQLite 裡沒有一份跟它競爭的「上次排序結果」**，所以回到 App
不需要拿它去對帳，五段式的 cache key 整個消失。§8.5 已經定了「已顯示 history 不倒帶」——
viewport 就是「已顯示」，本來就不該因為 revision 變了而重烤。

Invalidation 單向流：sync 套完 invalidations 之後 **patch** viewport（把 hidden／deleted／
blocked 的 id 拿掉），不是重新驗證整份。一篇貼文在眼前消失是一個誠實的事件，不是快取 bug。

SQLite 之所以留著（而不是把候選庫也塞進 MMKV），是因為它要**承接 MMKV 之後的落庫、
並且降低輪詢壓力**：候選庫能長到數千筆而不是幾百筆，同步頻率才跟著往下掉。一個要被
JS 全掃的陣列做不到這件事。

**Local SQLite `xrend.algorithm.db`**：

- 以 `localProfileKey` 分區的 Candidate Reservoir 與 delivery reasons；
- 以 `localProfileKey` 分區的 post embeddings；
- 每杯 shown／dismissed history；
- Info Subscriptions；
- Info Inbox；
- candidate lane cursors。

模型 artifact 從 bundled asset 複製到持久文件目錄時以 checksum 原子替換；不能只放 OS
隨時可清的 cache 後又假裝永遠存在，也不能在背景偷偷改成另一個模型版本。

### 13.2 Retention

| 資料 | Retention |
|---|---|
| shown／dismissed history | 7 天 |
| Candidate Reservoir | 48 小時時間窗為主；7 天或 2000 posts 為外圈硬上限 |
| embeddings | 1000 posts LRU，model 升版全清 |
| rejected suggestion cooldown | 30 天，只存 normalized target hash |
| Info Inbox | 30 天或 100 items，先到者 |
| Cups／Toppings／Avoids | 直到使用者修改或 reset |

### 13.3 使用者控制

設定新增「重置我的演算法」：

- 刪 Cups、Toppings、Avoids、Info Subscriptions、Candidate Reservoir、
  embeddings、inbox、cursors、viewports、婉拒 cooldown hashes 與 histories；
- 重建一杯空的「日常杯」；
- 不取消 Server following、source subscriptions、account 或 blocks；
- 操作需明確確認，完成後說明哪些 Server state 沒有被刪。

演算法資料不得寫 analytics、crash breadcrumbs 或 Server logs。第一版不跨裝置同步，
並從平台 cloud backup 排除；UI 誠實寫「只存在這台裝置，重裝會消失」。

第一版的本地 threat boundary 是平台 App sandbox、裝置檔案保護與 backup exclusion；
不宣稱能抵抗已解鎖、root／jailbreak 或實體鑑識存取。若未來要承諾額外 at-rest encryption，
Keychain／Keystore key lifecycle 與 SQLite field encryption 必須另立 security spec，不可只在
文案寫「加密」卻把明文索引留在旁邊。

---

## 14. 回饋與演算診斷

### 14.1 每篇貼文的動作

- `為什麼看到這篇`：開啟本地診斷；
- `多一點`：顯示由**這篇貼文本身**算出的 1–3 個可加元素（§7.4），使用者選一個。這是第一版
  唯一的建議來源；
- `少一點`：若命中既有 topping，讓使用者依 `extra → normal → light → 移除` 明確降級；
  若沒有既有 topping，只提供 dismiss 此篇或建立全域 Avoid，不建立隱藏負權重；
- `避雷`：建立作用所有杯子的 hard rule，執行前再次說明；
- `不要看這篇`：只 dismiss 此 post，不建立長期偏好。

### 14.2 診斷內容

預設卡片使用人話：

```text
來自：逛逛
咖啡加料：很符合
正常冰：長度不加不扣
新鮮度：剛剛發布
```

Advanced disclosure 才顯示：

- final local score；
- 每項 contribution；
- cosine similarity；
- modelVersion／scoringVersion；
- delivery reasons。

若使用 rules fallback，卡片只能顯示 exact keyword、topic、author、freshness、softness；
不能顯示「語意命中」。診斷完全本地生成，不發 request。

### 14.3 沒有 dwell observation

第一版不蒐集停留、可見度或 scroll velocity —— 沒有 viewability 引擎、沒有 observations 表。
理由見 §3.3。

實作上這是一條可測的性質，不只是「沒做」：**Feed 的 card 不得註冊任何 viewability 或計時
callback**，`onViewableItemsChanged` 只能用於分頁預取，不得寫入任何持久化狀態。

---

## 15. Local 資訊訂閱與通知

### 15.1 兩個不同概念

- **Source subscription**：Server 需要持續抓什麼；帳號層、可跨裝置。
- **Info subscription**：哪個杯子的哪些加料值得進資訊匣；裝置層、本地。

不能把兩者都只叫「訂閱」。UI 使用「追蹤／加入頻道」與「資訊提醒」區分。

### 15.2 第一階段：Local Info Inbox

- 每顆 topping 可切換「加入資訊提醒」；
- toggle 建立／刪除 §7.5 的 InfoSubscription，不改 Feed recipe revision；
- 一杯最多五顆 topping，因此不另建無限通知 rule 列表；
- Candidate sync 完成後，Client 對「新且尚未顯示」候選本地排序；
- 每杯每 6 小時最多產生一個 inbox item；
- 同一 post／canonical remote object 在同一裝置只產生一個 item；若同時命中多杯，item
  保存 matched cup ids，預設 deep-link 到當下分數最高的杯；
- 沒有符合內容就不產生，不能排程一則「可能有新東西」的假提醒；
- 首頁 Header 顯示 bell 與本地 unread badge；
- 點 item deep-link 到正確 cup／post；post 已 hidden／deleted 時移除並說明不可用。

Info Inbox 是唯一可靠的個人化通知紀錄；它在每次前景 candidate sync 後補齊。

### 15.3 第二階段：Best-effort OS alert

使用 `expo-notifications`＋background task：

1. 第一版 OS alert 只開放已登入裝置；guest 仍有 foreground Info Inbox；
2. Server 只保存 device push token、wake-enabled flag 與 explicit account/source eligibility；
3. Push payload 是 content-free wake signal，不含杯名、加料、關鍵字或貼文推薦；
4. Client 被喚醒後執行一次有上限的 candidate sync；
5. Client 本地決定是否建立 local notification；
6. 沒被 OS 喚醒時不補一則假的 generic alert，下次 foreground 只補 Info Inbox。

登出、換帳號或刪 account 時，先 unregister／停用舊 profile 的 push token，再切換本地
namespace；晚到的 wake task 若 profile key 或 token generation 不符，直接丟棄。

限制必須寫進 UI 與測試：iOS／Android 不保證 background/headless notification delivery，
force quit、Doze 或系統節流都可能延遲。每裝置最多兩次 wake windows／日，避免把省下的
Feed requests 變成 notification polling 成本。

OS alerts 預設 quiet hours 為裝置當地 23:00–08:00，使用者可調整或關閉；quiet hours 內
仍可更新 Info Inbox，但不顯示 OS alert。此設定只存在 Client，Server 不收到作息。

權限只在使用者明確開啟第一個 OS 資訊提醒時請求，不在 onboarding 請求。
拒絕權限後 Info Inbox 仍完整可用。

社交事件（未來的 reply／mention 等）若需要可靠 visible push，屬另一份 Server event
notification spec，不得塞進 local recommendation pipeline。

---

## 16. Loading、empty 與 error states

### 16.1 Feed

- 有 reservoir：第一 frame 畫真實 cached posts，背景 refresh；
- 無 reservoir：顯示真實 skeleton；
- Request 失敗但有 cache：保留 Feed，顯示 non-blocking stale state；
- Request 失敗且無 cache：error＋retry；
- Filter 後不足：顯示「這杯今天比較淡」；
- 模型未 ready：rules fallback＋可見狀態，不阻塞 Feed；
- Offline：只使用 reservoir，不建立宣稱「最新」的 diagnostics。

### 16.2 Cup editor

- Draft schema 壞掉：丟棄 draft，保留 active recipe；
- Active recipe schema 壞掉：備份 raw value、重建空日常杯並顯示可恢復錯誤；
- 第六 topping：replace flow；
- 第三杯：管理現有杯子，不付費牆；
- Save 失敗：不播放手搖成功動畫。

### 16.3 Model

- Artifact missing：從 bundled asset 復原；bundle 本身不可讀時維持 rules fallback，等 App
  repair／update，不發 runtime model download；
- Checksum mismatch：不載入，保留舊通過版本；
- Tokenizer／model version mismatch：清對應 embeddings；
- Inference throw／OOM：本 session circuit-breaker，停止重試並回 rules fallback；
- Semantic Avoid 暫停時必須標示，不能說內容已被擋。

### 16.4 Source

- `auth_required`、`unsupported`、`not_found`、`empty` 各自保留；
- `readable=true, usable=0` 仍可加入；
- Source health 不影響已存在的本地 semantic topping；
- Unsubscribe 不刪已 ingest posts，只停止未來專屬抓取。

---

## 17. Accessibility 與 motion

- 甜度、冰量與 topping control 最小 touch target 48×48；
- 每個級距有文字與 accessibility value，不靠杯色、球大小或位置單獨表達；
- 杯子 switcher 使用 tab role、selected state 與可讀杯名；
- Drag reorder 必須有「上移／下移」替代操作；
- 手搖、球球與 score change 尊重 Reduce Motion；
- Haptic 只用在 apply、replace、hard avoid confirmation，不在每個 slider tick 震動；
- Diagnostics 的加減分不能只靠紅綠；
- Dynamic Type 放大後不截斷核心語意；
- Screen reader 讀「半糖，推薦主動程度 50%」，不是只讀「半糖」。

---

## 18. 測試策略

### 18.1 Pure algorithm tests

- 同 candidates＋recipe＋versions → 相同 order；
- 加強一顆 topping 不會讓只受該 topping 正向影響的 post 下降；
- sweetness=0 時，明確 topping 仍會排序 Following／Channels 候選；
- sweetness=0 排除 pure Explore；
- hard avoid 永遠排除；
- reaction counts 改變不改 order；
- ranker 的輸入型別裡**不存在** dwell／viewability 欄位（第一版沒有這種資料，測試斷言的是
  它不可表達，不是它剛好沒被用到）；
- 接受 suggestion 才改 revision／order；
- 「多一點」給出的每一個選項，都能在觸發它的那篇貼文上找到對應的 topic／作者／長度／
  語意來源；
- `少一點` 不建立 Cup schema 以外的 hidden weight；
- 第六 topping 與第三杯被 schema 拒絕；
- arrangement 的 author／category／source run constraints；
- rules fallback 不產生 semantic explanation。

### 18.2 API tests

- Candidate route R2 calls = 0；
- D1 queries ≤ 2；
- block／hidden／raw／night filters 在 Query 1；
- Query 2 再檢查 public visibility，補兩段讀取 race；
- lane cursors 不互相覆蓋；
- same post 多 reason 只回一份 body；
- policy invalidations 在同一 Query 1 回傳並先於 candidates 套用；
- policy cursor 過期／超過 200 events 時 `resetReservoir=true`，不做 silent truncation；
- `need`、`exclude`、cursor schema 與上限；
- request body 出現 cup／topping／dwell 欄位時 validation 拒絕；
- guest Following 為空且不洩漏 account state。

### 18.3 Local storage tests

- 舊 MMKV 沒有 cup key 時建立日常杯；
- malformed JSON 不 crash render；
- clearing cache 不清 recipe／avoids；
- reset algorithm 不取消 server subscriptions／blocks；
- reset algorithm 會清 Info Subscriptions、policy cursor 與首屏 snapshots；
- modelVersion 換版只清 embeddings/ranked views；
- retention 與 LRU upper bounds；
- process death 後 draft、active recipe 與 candidate generations 不混淆。
- account A／account B 的 recipes、histories、inbox 與 delivery reasons 永遠不互讀；
- guest → account 合併（§6.1.1）：目標非空時**不搬**；搬完 guest namespace 不存在；
  只搬 Cups／Toppings／Avoids／Info Subscriptions，不搬 reservoir、embeddings、history
  與 cursors；使用者沒按同意就完全不搬；
- sync 途中換 profile 時，晚到 response 不寫入新 namespace；

### 18.4 UI tests

- bottom Sources tab 變 Cups；
- Home、Search、Cups、Settings deep links 與 back behavior；
- 換杯 0 network calls；
- apply recipe 0 network calls；
- reduced motion path；
- replace topping flow；
- source probe 的真實 errors；
- notification permission denied 仍有 Info Inbox；
- empty／stale／offline／model fallback copy。

### 18.5 Performance tests

- ONNX gate（§12.3）；
- 500-candidate SQLite queries 不阻塞 UI；
- 切杯不重算 post embeddings；
- Feed 捲動不產生任何 per-card 計時或 viewability 寫入（§14.3）；
- Candidate response size p95；
- 一次 candidate sync 至少供一般配方三頁 Feed，除非 hard filters／資料不足。

---

## 19. 驗收條件

| # | 條件 |
|---|---|
| A1 | 使用者可建立 1–2 杯，每杯 0–5 顆加料 |
| A2 | 切杯、編輯與套用配方皆為零 HTTP request |
| A3 | Server 永遠收不到杯子、加料、避雷、embedding、score 或 dwell |
| A4 | Feed 個人排序完全在裝置，Server response 不含 ranker 宣稱 |
| A5 | Candidate request R2 = 0、D1 ≤ 2、最多 90 posts |
| A6 | reactions 不進排序；dwell／viewability 資料在第一版根本不存在 |
| A7 | Server moderation、block、night mode 與 raw visibility 仍不可繞過 |
| A8 | ONNX 未 ready／失敗時 Feed 可用且誠實標示 rules fallback |
| A9 | 同 post embedding 跨杯只計算一次／modelVersion |
| A10 | 第六顆加料必須替換，沒有隱藏 active weights |
| A11 | 搜尋輸入階段 local-first，remote search 只在 submit 發生 |
| A12 | Fediverse 一般流程只顯示人物／話題／頻道；技術管理在設定 |
| A13 | Info Inbox 沒有符合內容時不製造通知 |
| A14 | Background push 未送達時，下次前景同步能補 Info Inbox |
| A15 | `bun run check-types && bun run test` 全綠 |
| A16 | Server visibility／block 變更在下一次成功 sync 透過 invalidations 收回本地副本 |
| A17 | guest 與不同 accounts 的本地配方、行為、候選 membership、資訊匣完全隔離 |

---

## 20. 分階段交付

### Phase 0：Model prototype gate（blocking，day 1）

- export／quantize initial embedding model；
- React Native 實機 inference spike；
- Chinese golden fixtures；
- 達成 §12.3 或選出較小、通過同一 contract 的 artifact。

**這個 phase 擋住所有依賴模型的工作與正式 UI**，理由見 §12.3：語意加料是杯子的主體，
不是可選配件。Phase 1 的 Server candidate supply 不依賴模型，而且 §12.3 的 plan B 也需要，
所以可以與 gate 並行；它不能被拿來當成提前開始杯子 UI 的理由。

此 phase 是 prototype，答案確定後刪除 throwaway UI／benchmark glue，只保留可重跑的
export、fixture 與 benchmark harness。

**Gate 本身需要實機**（iPhone 11 ／ Pixel 6a，或實際支援的最慢裝置）。可以委派出去的是
export／quantize pipeline、tokenizer parity、golden fixtures、ORT adapter 與 benchmark
harness；**跑出通過與否的那個數字不能委派** —— 沒有人能替一台不在手上的手機宣告 p95。

### Phase 1：Candidate supply

- 新 shared schemas；
- Candidate API 與 lane cursors；
- 聯邦 actor Following supply（不新增站內 `author_follows`）；
- policy invalidation cursor／event retention；
- storage indexes／tests；
- 舊 `/v1/feed` 暫時保留給已發布 Client。

### Phase 2：Local reservoir 與 ranker

- SQLite schema／retention；
- local rules ranker；
- ONNX adapter／embedding cache；
- fallback、diagnostics data；
- 既有 Feed UI 先接新 local pipeline，導覽暫不變。

### Phase 3：杯子 UX 與導航

- Cups bottom tab／editor；
- Home cup switcher；
- 甜度、冰量、五顆加料；
- draft／apply／shake／reduced motion；
- 移除 Home 話題 pager。

### Phase 4：搜尋與 Fediverse 融合

- local-first search；
- People／Topics／Channels／Posts sections；
- source probe／add actions；
- Sources 技術管理搬至 Settings；
- 移除 standalone Sources tab route 入口。

### Phase 5：Feedback 與 suggestion

- per-post diagnostics；
- more／less／avoid flows（「多一點」即為第一版唯一的建議來源，見 §7.4）；
- reset algorithm。

**不含**：viewability observations、pending suggestion gate —— 見 §3.3。

### Phase 6：Local Info Inbox

- per-topping info toggle；
- local inbox／unread／deep links；
- retention、foreground backfill；
- 不先要求 OS notification permission。

### Phase 7：Best-effort OS notifications

- `expo-notifications`／task manager；
- device token lifecycle；
- content-free wake payload；
- local selection；
- delivery limitation copy／tests。

### Phase 8：Legacy removal 與文件

- 支援中的 Clients 全部升級後，移除 Server ranker call path；
- 刪除／改寫 `rank/recommend.ts` 與舊 FeedResponse ranker field；
- 更新 `CLAUDE.md`、README、root `spec.md` 的衝突段落；
- 實測 Cloudflare row reads、response bytes、mobile energy 與 request 次數。

---

## 21. 決策紀錄與未解問題

### 21.1 沿用的保守預設

- 每杯最多五顆加料；
- Avoid Rules 第一版裝置全域；
- 杯子與行為資料不跨裝置同步；
- guest 與不同 accounts 使用獨立 local namespace，不自動合併；
- ONNX 初始 benchmark 使用 `bge-small-zh-v1.5`，必須過 prototype gate；
- Media-aware **ranking** 不在第一版（顯示在，見 §21.4）；
- Local Info Inbox 先於 OS notifications；
- OS personalized alerts 是 best effort，不承諾即時。

### 21.2 2026-08-05 grilling 後改掉的

| # | 原本 | 改成 | 理由 |
|---|---|---|---|
| 1 | 最多四杯 | **兩杯** | switcher day 1 要在，但兩杯就足以驗證所有多杯機制；上限是常數 |
| 2 | §5.4 宣告 R2 = 0 | **由 `text IS NOT NULL` 述詞＋三個 partial index 保證** | lane 沿單一 author／source 往回翻會出熱窗，`resolve()` 每列補一次 R2 GET |
| 3 | Server over-fetch 6× | **拿掉** | over-fetch 存在的理由是 Server ranker 會丟候選；排序移到 Client 後沒有東西要丟。540 → 90 rows／sync |
| 4 | 只寫「D1 queries ≤ 2」 | **保留 ≤2 statements 防 N+1，另以 rows read 預算與 query-plan 測試守成本** | Cloudflare 收的是列；查詢數必要但不足以代表成本 |
| 5 | 新增 `visibility_events` event log | **1 個 index ＋ 1 張 deletion tombstone 表** | `posts.hidden_at` 與 `blocks.created_at` 已經是時間戳；只有刪除需要墓碑 |
| 6 | lane 靜默停在熱窗邊界 | **每 lane 回報量出來的 `coveredSince`** | 跟搜尋同一條規則：靜默截斷再讓畫面看起來完整就是假資料 |
| 7 | MMKV 首屏 snapshot（五段 cache key，SQLite ready 後重新驗證） | **MMKV viewport／SQLite reservoir，語意不重疊** | 原設計是快取的快取；viewport 沒有競爭對手就不用對帳 |
| 8 | Reservoir 500 | **2000** | 庫存越深同步越少；這也是 SQLite 而非 MMKV 承接候選庫的理由 |
| 9 | 聯邦拉取方式未表態 | **第一版做 A（Server cron），§5.6 為 B（裝置直拉／離線模式）背書但不實作** | **2026-09-24 已被 §23 推翻：B 成為預設，A 留作選項。** ingest policy 搬進 core、response shape 對齊本地 fetcher，之後轉 B 不用重寫 pipeline |
| 10 | Phase 0 未說明失敗後果 | **Blocking day 1，且明文寫出 gate 沒過時第一版是什麼** | 語意加料是杯子主體；plan B 要先寫下來而不是臨時決定 |
| 11 | Following lane 含 private `author_follows` | **第一版只收聯邦 actor，不建站內追蹤關係** | 非對稱追蹤是 engagement 動態的基質，在反炎上產品裡要刻意決定；站內加權改用本地 `person` topping |
| 12 | dwell observation 產生 pending suggestion | **完全不觀察停留；建議只從「多一點」即時算出** | 原設計沒有定義「概念」怎麼從貼文推導，而建議句是一個關於使用者行為的事實宣稱；且 §14.1 已經在做同一件事 |
| 13 | guest 資料不合併進 account | **合併，但只搬宣告狀態、目標須為空、單向一次性、需明確同意**（§6.1.1） | 註冊那一刻把配方丟掉是在懲罰轉換；候選庫不搬是因為 delivery reason 會指向不存在的關係 |
| 14 | Reservoir 用固定篇數（500／2000） | **48 小時時間窗為主控，2000 降為硬上限；Client freshness 半衰期 24 小時** | 到貨速率由使用者訂了幾個來源決定，固定篇數對誰都不對；半衰期取窗長一半，整個庫存才排得出來 |
| 15 | low-water 門檻算在 hard filter 之後 | **必須算在之前** | 否則同步的時機會反映避雷濾掉多少，等於用請求節奏洩漏配方 |

### 21.3 開工前的未解問題

**無。** 2026-08-05 的 grilling 已經把 §21.2 的 15 項全部收斂，這份文件可以直接當
implementation plan 的輸入。

### 21.4 2026-08-06：遠端圖片只做顯示

§2.2 原本把圖片整條排除，理由是「在 ingest、storage、wire 與 UI 有完整媒體模型以前，
不假裝知道貼文是否有照片」。那句話對的部分是**理解**，錯的部分是它連帶擋掉了顯示 ——
而顯示不需要媒體模型，只需要一個 URL。

實際的後果比「feed 沒有圖」更難看：Mastodon 上「一張照片 ＋ 一句短話」是最常見的貼法，
`htmlToText` 之後如果一個字都沒剩，`noteFrom` 回 `null`，整篇記進 `skipped.empty`。
也就是說圖文貼文不是進來了但圖沒畫，是**整類內容從來沒進過資料庫**。

改成：

| 做 | 不做 |
|---|---|
| ingest 讀 `media_attachments`／AP `attachment` | 自己發文上傳（沒有 endpoint、沒有配額、沒有 moderation） |
| `posts.images_json` 一個 D1 欄位 | 複製或 proxy 進 R2 |
| `PostSchema.images`（`url`／`width`／`height`／`alt`／`blurhash`） | 全螢幕檢視器、影片、GIF |
| 手機用 `expo-image` 直接向來源站台載圖 | 任何 media 排序訊號 |

四件釘死的性質：

1. **URL 進 D1 欄位，不進 R2 body。** body 本來就免費（`putPost` 已經整包封存），
   但 feed 是零次 R2 讀取 —— 從 body 取圖 URL 等於每張卡片一次 GET，正是
   `__tests__/storage-split.test.ts` 存在的目的。`evictColdBodies()` 因此**不清**這一欄：
   那不是內容，是幾百 bytes 的參照。
2. **hotlink，不落地。** 圖片留在作者自己的伺服器，所以他刪掉就真的不見，xrend 不會變成
   第二個 host。代價寫在下面。
3. **`preview_url` 優先於 `url`。** 原檔是手機相機的幾 MB；一張卡片四張的 feed 對讀者是
   貴的滑動，對捐頻寬給我們的站台是不禮貌的。Mastodon 自己的 timeline 也是給 preview，
   而「照片更清楚」不是有水豚叫人別滑的 app 要競爭的軸。
4. **降溫器對照片零能力，而且不假裝有。** 唯一把守是上游那條既有規則：作者自己標
   `sensitive` 或加 content warning 的貼文本來就不收（`mastodon.ts` 的 `rejection()`、
   `outbox.ts` 的 `note.sensitive`）。**那條 refusal 在文字時代是禮貌，現在是防線** ——
   改它之前先讀這一段。

已知代價，刻意接受：**hotlink 會把讀者的 IP 洩漏給每一個來源站台。** 換掉的方式是 proxy
或搬進 R2，兩者都讓 xrend 變成別人圖片的再散布者並吃下儲存成本。目前選擇維持參照語意；
要翻案的話動的只是 `attachments.ts` 產出的那個字串，不是資料模型。

還有一件**沒有**跟著改：ingest 仍然要求貼文有文字。純圖無字的貼文照舊記進
`skipped.empty` —— 那種卡片沒有任何可降溫的東西，而「圖文」要的是圖加文。要收純圖貼文
是另一個決定。

實作過程中會出現的參數（48 小時窗、24 小時半衰期、40／20 門檻、2000 上限）都標成
`scoringVersion` 涵蓋的常數，是拿實際到貨速率調的旋鈕，不是需要回頭重開的設計決策。

### 21.5 2026-09-24：裝置直拉成為預設（推翻 §21.2 #9）

見 §23。

### 21.6 2026-09-28：懶伺服器、聯邦飲料單、Phase 4／8 收尾

見 §24。

---

## 23. 裝置直拉（§5.6 B）成為預設，伺服器代抓（A）留作選項

### 23.1 決定

使用者要的是 RSS reader 的機制：**我訂什麼，只有我的手機知道。** 所以聯邦來源預設由手機
自己讀，xrend 伺服器從頭到尾不知道那份清單；想要「App 關著也更新」的人可以把個別來源交給
xrend 代抓。選擇是**每個來源各自**的，設定頁的「新的來源由誰去抓」只決定新來源的預設，
已經加的留在原處、可在來源頁個別搬（手機 → xrend 會先明講 xrend 將因此知道）。

訪客沒有帳號可以掛伺服器訂閱，所以訪客的來源一律在手機上 —— 這也讓「先看看」第一次能加來源。

### 23.2 §5.6 列的代價，逐條怎麼處理

| 代價 | 處理 |
|---|---|
| N 台裝置 × M 個來源直接敲別人的站 | 每來源最短 15 分鐘、下拉刷新最短 2 分鐘；一輪最多 8 個、同一 host 最多 2 個、host 內循序；失敗退避（暫時性 15→30→…→6h，永久性 24h）。延後的數量畫面照講 |
| 沒有跨裝置共用的 dedupe | 本地 `device_imports` 以 object id **和** canonical URL 去重（Matters 的 Article＋companion Note）；伺服器也送來同一篇時，管線以 `remote.url` 收成一張卡，留伺服器那份 |
| 裝置上要重做 ingest policy | 不重做：讀取器與 `prepareRemoteNote` 已搬進 `packages/core/src/fediverse/`，Worker cron 與手機跑同一份 |
| 耗電 | 只在前景刷新時跑，沒有背景輪詢 |
| 使用者 IP 暴露給每個來源站 | 無法消除，設定頁與加來源畫面**明寫**，這是選 A 的理由之一 |
| 收不到 `Delete` 推播 | 以「覆蓋時間窗」對帳（`core/fediverse/window.ts`）：一次讀取頁面的最舊與最新時間之間，先前匯入卻不在這次結果裡的就撤下；還在但內容改了就就地更新。窗外不做推論。伺服器 cron 用同一套規則補上了原本「只加不刪」的洞 |

### 23.3 不變式

- **伺服器 lane 的 `need` 看不到裝置供應。** 裝置抓的貼文帶 `via: 'device'` 的 delivery reason，
  reason key 前綴 `device:`，`countLaneInventory` 不歸入任何 lane。否則請求大小會隨你私下讀了
  多少而下降 —— 那正是裝置直拉要藏的東西（§4.1）。
- **raw 預設拒絕。** 手機只在帳號開了暴力模式時才收 hot 貼文；管線對任何 `raw` 貼文，
  沒開模式就丟（`HardFilterReason: 'raw'`），關掉模式立即生效。
- **宵夜模式仍是伺服器說了算。** 裝置貼文跟伺服器貼文走同一個 mode 過濾；沒同步成功時，
  手機可以依自己的時鐘**進入**宵夜，但不能自己**離開**（取上次伺服器答案與裝置時鐘的較嚴者）。
- **裝置貼文沒有伺服器身分**（id 前綴 `dev:`）：不顯示反應列、沒有檢舉；選單唯一的動作是
  「不看這個作者」—— 本機、全部杯子的 author avoid rule。
- **撤回不等於遺忘。** `removePosts()` 不動 `device_imports`，否則下一次讀取會把撤下的貼文當新的收回來。
- **只搬宣告狀態。** 訪客註冊時，手機來源清單跟杯子一起搬（§6.1.1 的 sheet 會列出來源名稱）；
  run state 與匯入紀錄屬於候選庫，不搬。刪除帳號時清單一併刪除；「重置我的演算法」不刪
  （跟伺服器訂閱一樣屬於取得關係，§13.3）。

### 23.4 同時修掉的

- **refresh 永遠拿不到更新的貼文。** 伺服器只由新到舊單向分頁，而 client 每次都送已儲存的
  cursor；lane 一旦 `exhausted` 也不再問。改成 refresh 是 head sync（lane cursor 送 null、
  每條 lane 至少要 20 篇、exhausted 也照問），分頁才走 tail；head 回來時保留仍有效的 tail cursor。
  已知代價：兩次 refresh 之間若超過一頁新內容，中間那段會被跳過 —— 候選庫是窗，不是檔案庫。
- **任何伺服器都能刪任何匯入的貼文**（inbox `Delete` 的擁有者檢查是恆真式）→ 改為比對簽章者；
  支援 actor 自刪與 `Update`。
- 來源退避（migration 0008）、同 host 每輪一個、訂閱只讀一次、`htmlToText` 對超界實體會丟
  RangeError、Misskey 作者名讀成內部 id、Matters inline outbox 讀到最舊 40 篇、未來時間戳置頂、
  authorized-fetch 站的 outbox 改走同一人的 Mastodon API、自己串文的回覆不再被丟。
- 離線／同步失敗但有快取時的 stale 提示、回前景同步、換杯後顯示該杯上次畫面、分頁同步 60 秒冷卻、
  compose 的宵夜判斷改讀上次伺服器 mode（原本讀一個已經沒人寫的快取）。

---

## 24. 2026-09-28：伺服器變懶、聯邦飲料單、收尾

### 24.1 伺服器不排序任何東西（Phase 8 完成）

產品方向很明確：**伺服器越沒用越好。** 它只做全站規則與供應，其他都是手機的事。

| 項目 | 之前 | 現在 |
|---|---|---|
| `GET /v1/feed` | 伺服器 `recommend()` 排好一頁 | **410 `gone`**，訊息指向 `POST /v1/feed/candidates`；註冊在 session／rate-limit middleware 之前，不花一次 D1 讀取 |
| `GET /v1/topics/:topic` | `recommend()`，讀 `limit × 4` 列 | 新到舊、讀剛好 `limit` 列。宵夜模式原本藏在 `recommend()` 裡，現在是 `listTopicPosts` 的 SQL `categories` 條件（頁面是滿的，不是被排序器丟到剩一半） |
| `rank/recommend.ts`、`FeedResponse.ranker` | 存在 | 刪除；`TopicPostsResponse` 沒有 `ranker` 欄位 |
| 搜尋分頁的話題目錄 | 每次進分頁 `GET /v1/topics` | 手機用自己的候選庫算（`localTopicDirectory`），同一條「按軟度排、不按數量」規則，計數標成 `sampled`。打開分頁零 request |
| 設定 | — | 新增「伺服器在做什麼」：伺服器做的（很少）、只在手機上的、**伺服器會知道的**。每一行都是程式真的守著的性質 |

`listCandidates` 還留著給五個測試檔用，沒有任何 route 呼叫它；把那些測試搬到 `listCandidateLanes` 之後就可以刪。

### 24.2 Phase 4：搜尋與聯邦融合（完成）

照 §10.2 實作：打字搜手機（候選庫 `searchReservoir`、手機來源清單、飲料單），零 request；submit 或按「去問伺服器」才打 `/v1/search`，伺服器結果以 id 跟本機結果去重。四個產品詞（人物／話題／頻道／貼文）；人物一律是聯邦帳號（§5.5）。避雷與暴力模式在本機搜尋照樣生效。

貼上的東西由 core 的 `resolveSourceInput` 解析：`@user@host`、個人頁 URL、`#tag@host`、`/tags/<tag>` URL → 可試喝的卡片；裸網域 → 那家分店。標籤一樣過零容忍熱度檢查，貼一個會吵起來的標籤不會變成訂閱按鈕。自由文字可以直接「加料到這杯」（§10.3 最後一種）。

### 24.3 聯邦飲料單：一個 reader 的「探索」頁，台灣優先

§23 讓來源預設住在手機上之後，最弱的一環是**找來源**：只有一個 host＋tag 的表單和 FediDB 的站台清單。一般 RSS reader 都有一份整理過的目錄，聯邦宇宙更需要 —— 哪個 host 的哪個 tag 對未登入的讀者開放，從網域看不出來。

做法是同一套珍珠奶茶語言：

- **分店**（instance）、**品項**（一個分店的一個 tag／帳號＋人宣告的分類）、**套餐**（幾個品項一次點）。資料在 `packages/core/src/source-menu.ts`。
- 2026-09-27 匿名實測：`social.slat.org`、`klog.tw` 的 tag timeline 開放且中文軟標籤量足；`g0v.social` tag 一律 422，但公開名冊與 outbox 開放；`taiwan.wtf` tag 開放但中文量少；`matters.town`、`mistyreverie.org` 只能讀人。飲料單上的每一個 tag 都是那天讀得到、有近期公開非 sensitive 貼文的。
- **試喝 → 點這杯 → （也加料到這杯）。** 飲料單是那天的事實，不是承諾，所以一定先試喝。手機試喝時畫面上的樣品是跑過 `prepareRemoteNote` 的、**真的會進來的降溫後文字**；確認時沿用那次讀取匯入。加料是第二個、分開的選擇。
- **人物從分店自己的公開名冊來**（Mastodon `/api/v1/directory`，只列本人勾 discoverable 的帳號），手機直接讀、照分店的順序、不帶數字、跳過 bot、自介只在 calm 時顯示。具名帳號只放 operator 自己的 presets —— xrend 不從人群裡挑一個陌生人放上菜單。
- **沒有榜。** 沒有熱門、沒有訂閱數、沒有「大家都在喝」。順序就是檔案的順序。

已知代價：飲料單會過期。對策是試喝（過期的那一行會誠實地說讀不到）加上 `menuItemProblems()` 的測試（保證每一行至少仍通過 add 畫面同一套驗證）；**不做**自動健康檢查 cron —— 那是伺服器替每個人去敲別人的站，正好是這一節要避免的。

### 24.4 杯子插畫

Cup editor 的杯子從幾何色塊換成 `react-native-svg` 插畫（`components/cups/art/`）：封膜、粗吸管、隨 accent 變色的茶（奶茶／抹茶／芋頭／蝶豆花）、甜度＝黑糖虎紋條數、冰量＝冰塊數、加料＝珍珠（語意）／布丁（人物）／椰果（形式）且大小隨濃度，旁邊坐著頭頂柚子、閉著眼睛的水豚店長。甜度與冰量的選項各有方糖與冰塊小圖。

§8.1 的規則不變：**label 與 strength 文字才是權威**，加料名字是疊在畫上的真文字（不是畫進 SVG 的字），所有圖形只是次要提示；§8.6 的手搖動畫保留，Reduce Motion 下閒置動畫全部停止。

### 24.5 其他收尾

- §8.5：離開編輯器時的提示改成「搖好／不要這次調整／留下來」。切換 tab 不會觸發 `beforeRemove`，所以 blur 時也會問（此時已經離開，按鈕變成「等等再說」，草稿保留）。
- §9.3：兩杯已滿時 switcher 的 `＋` 變成寫著「最多兩杯」的按鈕，點了說明怎麼管理現有的杯子，不引導付費。
- 刪除沒人用的 `SegmentedTabs`（首頁「全部／話題」pager 的殘骸）。
- **仍然開著的**：Phase 0 的實機 gate（§12.3）與 benchmark 畫面的清理 —— 要實機數字才能判，不能委派。

---

## 22. 參考

- 現行 Server ranker：`apps/api/src/rank/recommend.ts`
- 現行 Feed route：`apps/api/src/routes/feed.ts`
- 現行 Feed hook：`apps/mobile/libs/feed/use-feed.ts`
- 現行來源 route：`apps/api/src/routes/sources.ts`
- 現行來源 UI：`apps/mobile/app/(tabs)/sources.tsx`
- 現行搜尋 UI：`apps/mobile/app/(tabs)/search.tsx`
- 現行 wire schema：`packages/core/src/schemas.ts`
- [ONNX Runtime React Native](https://github.com/microsoft/onnxruntime/tree/main/js/react_native)
- [ONNX Runtime mobile deployment](https://onnxruntime.ai/docs/tutorials/mobile/)
- [ONNX Runtime quantization](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html)
- [BAAI/bge-small-zh-v1.5 model card](https://huggingface.co/BAAI/bge-small-zh-v1.5)
- [Expo notification behavior](https://docs.expo.dev/push-notifications/what-you-need-to-know/)
- [Expo SDK 57 notifications](https://docs.expo.dev/versions/v57.0.0/sdk/notifications/)
- [Apple background updates](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app)
