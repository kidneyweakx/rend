把 Threads（脆）的反面做成 **xrend（軟）**，這個定位簡直打中了當前台灣社群最欠缺的「紓壓與排毒需求」！

Threads 的核心是「高張力、快速炎上、脆皮易碎（容易戰起來）」，那 **xrend（軟）** 的核心就是「躺平、不反抗、高脂肪防禦力」**。要讓這個產品有梗又吸引台灣人，關鍵在於**把「消極對抗極化」做成一種幽默的儀式感。

以下是幾個可以讓這個概念極度有梗的產品設計與行銷亮點：

---

## 1. 介面與功能梗：把「反炎上」做得很有戲

### ☁️ 符號與互動機制

* **按讚數？不，是「軟爛度」**：取消按讚與轉發次數，改用 **🧋（喝一口）**、**🫠（融化了）**、**☁️（飄過）**。
* **「算了啦」按鈕（The "Whatever" Button）**：當你打好一段字想跟別人爭論時，底下沒有「發布」，只有一個大大的「算了啦」按鈕。點下去會跳出煙花動畫：「恭喜你節省了 20 分鐘的人生！」

### 🛡️ 吵架演算法（Anti-Drama Algorithm）

* **字詞降溫器**：系統偵測到政治戰、男女戰、情緒勒索或密集驚嘆號時，貼文字體會**自動變淡、縮小**，甚至自動加上文字濾鏡。
* *原文：*「這家店到底在排什麼？吃起來超難吃根本盤子！！！」
* *軟化後：*「這家店人很多，可能不太合我胃口～大家隨緣排隊～」


* **情緒限制**：禁止使用連續兩個以上的「！」，系統會強制把「！」替換成「～」或「 (⁠*⁠´⁠ω⁠｀⁠*⁠) 」。

---

## 2. 推播內容：全台灣最「廢」的和平演算法

Threads 推播讓你血壓升高，xrend 只推播「毫無殺傷力但莫名療癒的小事」：

* **「今日貓狗卡路里」**：純粹推播路邊貓咪的睡相、柴犬卡在水溝蓋的圖。
* **「食物和平條約」**：只討論不引戰的吃喝，例如「這杯珍珠奶茶今天茶味滿剛好的」、「便當裡的茄子今天很軟爛」。
* **「無效知識社群」**：推播一些知道了也不會變厲害的冷知識（例如：你知道雲林其實沒有雲林車站嗎）。

---

## 3. 社群文化與定位營造

| 特點 | Threads (脆) | **xrend (軟)** |
| --- | --- | --- |
| **主要情緒** | 焦慮、憤怒、開戰、認真討論 | 沒關係、算了啦、好高興喔、躺平 |
| **用戶行為** | 轉發引戰文並附上冷嘲熱諷 | 看到爭執默默留下一個 🫠 然後離開 |
| **文末標籤** | `#意見不同歡迎討教` | `#隨便啦` `#沒差` `#大家開心就好` |

> **標語提案（Slogan）：**
> * 「Threads 太脆容易碎，來 xrend 這裡軟爛一下。」
> * 「全台第一個人類降溫排毒社群。」
> 
> 

---

## 4. 營運爆點：防禦型社群的「特別活動」

* **晚間 11 點「強制宵夜時間」**：超過晚上 11 點，全站自動進入「宵夜模式」，首頁只允許出現蛋餅、鹹酥雞、滷味的照片，禁止討論任何嚴肅話題。
* **防捲機制（Anti-Grind Lock）**：連續下滑超過 15 分鐘，畫面會直接變成滿版的水豚沉思圖，並顯示：「你已經看夠多和平訊息了，現在去喝杯水或伸展一下。」

<br>

---
---

<br>

# 工程 spec：營運成本與訂閱制

> 上半部是 xrend 要成為什麼。這半部是它怎麼撐得住 —— 一個沒有廣告、沒有排行榜、
> 不賣觸及的社群，錢從哪裡來，又燒到哪裡去。

兩件事寫在一起，因為它們是同一個問題的兩半：

- **Part A** 把營運成本從「隨讀取線性成長」壓成「幾乎是固定費用」。
- **Part B** 是唯一一個每次使用都真的花錢的功能，所以它是唯一適合收費的功能。

先做 A。B 的收入在 A 修好之前補不到那個洞 —— 燒錢的是免費與訪客的讀取，付錢的是少數。

---

## 0. 驗收條件

| # | 條件 | 怎麼驗 |
|---|---|---|
| 1 | 1000 DAU 的月營運成本 ≤ US$10 | 見 §2.7 的用量模型；上線後對 Cloudflare 帳單 |
| 2 ✅ | 一頁 feed 的 R2 操作數 = **0** | `storage-split.test.ts` 用會計數的 bucket 打整條 `POST /v1/feed/candidates` 路由（2026-09-28 起 `GET /v1/feed` 回 410，見 cups spec §24） |
| 3 ✅ | 一頁 feed 的 D1 查詢數 ≤ 2 | `listCandidateLanes` + `getPostsForViewer`，加上 session 讀帳號那次 |
| 4 | `bun run check-types && bun run test` 綠 | CI |
| 5 | 免費用戶每月 5 次 AI 降溫，用完退回規則引擎 | §3.2 的測試 |
| 6 | `softenedBy` 永遠等於實際跑的引擎 | §3.7 的不變式測試 |
| 7 | 訂閱不會讓任何一則 `hot` 貼文發得出去 | §3.7 的不變式測試 |

**非目標**：多語言降溫、AI 排序、Android、Web 客戶端、自架託管。

---

## 1. 現況：錢花在哪裡

`apps/api/src/storage/reactions.ts:14` 的註解已經誠實寫下來了 ——
**一頁 feed，每則貼文一次 `list()`**。

一頁 feed（`limit=20`，`apps/api/src/routes/feed.ts:58`）：

| 呼叫 | 次數 | R2 Class |
|---|---|---|
| `listCandidates`（120 個候選） | 1 | A |
| `blockedIdsFor` | 1 | A |
| `readReactionsFor` | **20** | **A** |
| `getPosts` | 20 | B |
| `optionalSession` → `getUser` | 1 | B |

**22 次 Class A**，其中 20 次只為了算三個反應數字。Class A 是 $4.50/百萬，
Class B 是 $0.36/百萬 —— 所以那 20 次 list 是整張帳單的 **92%**。

而 `feat: read without an account` 之後讀取不需要帳號，這條成長曲線沒有天花板，
也沒有對應的收入路徑。

同一個結構還造成三個**產品**上的妥協，它們比錢更值得修：

| 妥協 | 位置 | 現況 |
|---|---|---|
| 搜尋只掃最近 150 則 | `SEARCH_SCAN_LIMIT`（`packages/core/src/schemas.ts:32`） | 畫面得說「只找了最近 N 則」 |
| 話題目錄會提早停 | `MAX_DIRECTORY_LIST_CALLS = 3` | 回 `sampled: true` |
| Operator 佇列會截斷 | `MAX_HIDDEN_LIST_CALLS = 4` | 回 `truncated: true` |

這三個都是「用 object key 模擬索引」的必然結果，不是調參數能解決的。

---

## 2. Part A：D1 是索引，R2 是內容庫

### 2.1 分工原則

> **D1 放「要被查詢、計數、排序、過濾」的東西。R2 放「只會被整份讀出來」的東西。**

| | D1 | R2 |
|---|---|---|
| 貼文的可排序欄位（id / 作者 / 分類 / 熱度 / 時間 / 隱藏旗標） | ✅ | — |
| 貼文內文 | 🟡 **只有熱窗** | ✅ **永久真相** |
| 反應（誰按了什麼；數字是 aggregate 出來的，沒有計數器欄位） | ✅ | — |
| 話題連結、封鎖、檢舉 | ✅ | — |
| 帳號紀錄、`tokenEpoch`、訂閱狀態 | ✅ | — |
| 聯邦私鑰、WebAuthn challenge | — | ✅（Phase 3 再議） |

**為什麼內文不全進 D1**：D1 有 10 GB 硬上限，而聯邦 ingest 的量由**別的站台**決定，
不由我們決定。把一個有天花板的資源交給外部來源決定消耗速度，是慢性自殺。
R2 沒有這個上限。

**為什麼熱窗要在 D1**：如果 feed 得「D1 查完再去 R2 撈 20 次」，那只是把 20 次
Class A 換成 20 次 Class B —— 便宜 12 倍，但仍然隨讀取線性成長。熱路徑的目標是
**零次 R2 讀取**。

### 2.2 熱窗（hot window）

`posts.text` / `posts.original_text` 在 D1 裡是一份**有界的快取**，不是真相。

兩道獨立的閘，取先到者：

```
TEXT_WINDOW_DAYS = 180      # 時間窗
TEXT_WINDOW_ROWS = 400_000  # 硬性列數上限 —— 防的是 ingest 暴衝
```

行數上限是重點：時間窗擋得住正常成長，擋不住某天有人在
`FEDIVERSE_TAG_SOURCES` 裡加了一個每分鐘幾百則的 hashtag。

**驅逐**：cron（現有的 `*/15`）跑
`UPDATE posts SET text = NULL, original_text = NULL WHERE …`。
**只清內文欄位，永遠不刪列** —— 那一列是索引本身。

算術（給之後調參用）：420 字上限（`POST_MAX_LENGTH`）→ UTF-8 最壞 1.26 KB，
估計平均約 600 B。

| 每天新增貼文 | 180 天的熱窗大小 |
|---|---|
| 500（本地為主） | ~54 MB |
| 2,000（ingest 開滿） | ~216 MB |
| 400,000 列上限觸頂 | ~480 MB |

D1 方案內含 5 GB，硬上限 10 GB。最壞情況用掉 5%。

### 2.3 Schema

```sql
-- ── 帳號 ────────────────────────────────────────────────────────────
CREATE TABLE users (
  id             TEXT PRIMARY KEY,          -- u_<uuid>
  created_at     INTEGER NOT NULL,
  token_epoch    INTEGER NOT NULL DEFAULT 0
);

-- ── 貼文 ────────────────────────────────────────────────────────────
CREATE TABLE posts (
  id             TEXT PRIMARY KEY,          -- 格式不變：inverted-ts-<rand>
  author_id      TEXT NOT NULL,             -- 'u_…' 或 'remote:@who@host'
  category       TEXT NOT NULL,
  heat           REAL NOT NULL,             -- residualHeat.score
  heat_json      TEXT NOT NULL,             -- 完整 HeatReport，wire 要用
  softened_by    TEXT NOT NULL,             -- 'none' | 'rules' | 'gemini-flash'
  created_at     INTEGER NOT NULL,
  hidden_at      INTEGER,                   -- NULL = 在流通中
  -- 反應與檢舉數字**不在這裡**。見 §2.5：會漂移的計數就是假數字，直接 aggregate。
  remote_json    TEXT,                      -- RemoteOrigin，本地貼文為 NULL
  -- 熱窗快取。NULL = 已驅逐，去 R2 拿。
  text           TEXT,
  original_text  TEXT
);
CREATE INDEX posts_feed   ON posts (hidden_at, created_at DESC);
CREATE INDEX posts_author ON posts (author_id, created_at DESC);
CREATE INDEX posts_hidden ON posts (hidden_at) WHERE hidden_at IS NOT NULL;

-- ── 反應 ────────────────────────────────────────────────────────────
CREATE TABLE reactions (
  post_id  TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL,
  kind     TEXT NOT NULL,                   -- 'sip' | 'melt' | 'drift'
  PRIMARY KEY (post_id, user_id)
);

-- ── 話題 ────────────────────────────────────────────────────────────
CREATE TABLE post_topics (
  post_id  TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  topic    TEXT NOT NULL,
  PRIMARY KEY (post_id, topic)
);
CREATE INDEX post_topics_topic ON post_topics (topic, post_id);

-- ── 封鎖 / 檢舉 ─────────────────────────────────────────────────────
CREATE TABLE blocks (
  blocker_id TEXT NOT NULL,
  blocked_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX blocks_blocked ON blocks (blocked_id);   -- 刪帳號要反向掃

CREATE TABLE reports (
  post_id     TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  reporter_id TEXT NOT NULL,
  reason      TEXT NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (post_id, reporter_id)         -- 一人一列，數 key 就是數人
);

-- ── 訂閱（Part B）───────────────────────────────────────────────────
CREATE TABLE subscriptions (
  user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status          TEXT NOT NULL,             -- active | grace | expired | revoked
  entitlement     TEXT NOT NULL,             -- RevenueCat entitlement id
  product_id      TEXT NOT NULL,
  store           TEXT NOT NULL,             -- APP_STORE | PLAY_STORE | …
  -- RevenueCat 事件裡的 original_transaction_id。UNIQUE 的意思是：
  -- 一個 Apple 訂閱只能餵養一個 xrend 帳號。TRANSFER 事件會搬動它。
  original_txn_id TEXT NOT NULL UNIQUE,
  expires_at      INTEGER NOT NULL,
  environment     TEXT NOT NULL,             -- PRODUCTION | SANDBOX
  updated_at      INTEGER NOT NULL
);

CREATE TABLE ai_quota (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period   TEXT NOT NULL,                    -- 'YYYY-MM'，台北時間
  used     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, period)
);
```

`heat_json` / `remote_json` 存 JSON 字串而不是攤平成欄位：它們只被整份讀出來給
wire schema，從來不被查詢。攤平只會製造要跟 `packages/core` 同步的第二份型別。

**post id 格式不變。** inverted-timestamp 在 D1 已經沒有排序用途（有
`ORDER BY created_at DESC`），但那個 id 出現在已經 federate 出去的 URL 裡，改了
就是把別的站台快取的東西指向不存在的地方。

`period` 用「台北時間的 YYYY-MM」當 key，所以**額度不需要重設 job** —— 換月就是換一列。

### 2.4 熱路徑：一頁 feed

> 2026-09-28 註：這一節記的是當時伺服器排序的 feed。之後排序整個搬到手機、`rank/recommend.ts` 已刪除、`GET /v1/feed` 回 410 —— 見 `docs/specs/2026-08-05-client-owned-feed-cups-design.md` §24。零 R2／兩句 D1 的不變式由 `POST /v1/feed/candidates` 繼承。

**查詢 1 —— 候選窗**（`recommend()` 是純函式，完全不動）：

```sql
SELECT id, author_id, category, heat, created_at
FROM posts
WHERE hidden_at IS NULL
  AND created_at < ?cursor
  AND category IN (?…)                       -- allowedCategoriesAt(nightSnack)
  AND author_id NOT IN (
        SELECT blocked_id FROM blocks WHERE blocker_id = ?viewer
      )
ORDER BY created_at DESC
LIMIT 120;                                    -- limit × CANDIDATES_PER_PAGE
```

封鎖從第二次 round-trip 變成同一句 SQL 的子查詢。訪客（`viewerId === null`）
那段整個省掉。

**查詢 2 —— 排名活下來的那 20 則**：

```sql
SELECT p.id, p.author_id, p.category, p.heat_json, p.softened_by, p.created_at,
       p.hidden_at, p.remote_json, p.sip, p.melt, p.drift,
       p.text, (p.original_text IS NOT NULL) AS has_original,
       r.kind AS viewer_kind
FROM posts p
LEFT JOIN reactions r ON r.post_id = p.id AND r.user_id = ?viewer
WHERE p.id IN (?, ?, …);
```

反應計數、觀看者自己按了什麼、貼文內文，全部在這一句裡。

**成本**：約 145 列讀取，**0 次 R2 操作**。

`text IS NULL`（已驅逐）的列退回 R2 —— 但排序的 freshness 半衰期是 6 小時
（`rank/recommend.ts:51`），180 天前的貼文分數趨近 0，所以 feed 路徑上這件事實務上
不會發生。**但仍然要寫這條 fallback**，不然某天調小熱窗就會出現空白貼文。

### 2.5 寫入路徑與順序

> **索引是「看得見」這件事本身。所以建立時最後寫索引，刪除時最先刪索引。**

**發文** —— R2 先，D1 後：

1. `bucket.put(posts/<id>.json, StoredPost)` — 內容落地
2. D1 `batch()`：`INSERT INTO posts` + `INSERT INTO post_topics`

中途死掉 → R2 有一份沒有索引的孤兒，看不見、無害、可以掃回來。
反過來的順序會是「索引存在但內文不存在」，畫面上就是一則空白貼文。

**刪文** —— D1 先，R2 後：

1. D1 `batch()`：`DELETE FROM posts WHERE id = ?`（`ON DELETE CASCADE` 帶走
   reactions / post_topics / reports）
2. `bucket.delete(posts/<id>.json)`
3. 聯邦 `Delete`（`waitUntil`）

中途死掉 → R2 孤兒，同樣無害。

**反應** —— 一句 upsert，**沒有計數器**：

```sql
INSERT INTO reactions (post_id, user_id, kind) VALUES (?1, ?2, ?3)
  ON CONFLICT (post_id, user_id) DO UPDATE SET kind = excluded.kind;
```

> **這裡跟原本的設計不一樣，實作時改的。**
>
> 原本寫的是把 `sip` / `melt` / `drift` 去正規化到 `posts` 上，理由是
> 「`sip = sip + 1` 是 SQLite 在交易裡求值的，不會漂移」。那句話**只對了一半**：
> 兩個**不同**使用者同時按不會互相蓋掉，但**同一個人**連點兩下會 —— 兩邊都讀到
> `prev = null`，兩邊都 +1，而 primary key 讓第二次變成 UPDATE 而不是 INSERT。
> 計數就多了一。
>
> 修得掉（把 delta 也寫進 SQL、放同一個交易），但那要求「別忘了對帳」這件事永遠
> 成立。**直接從 rows 上 aggregate 就沒有帳可以對**：
>
> ```sql
> COALESCE(SUM(r.kind = 'sip'), 0) AS sip, …
> MAX(CASE WHEN r.user_id = ? THEN r.kind END) AS viewer_kind
> ```
>
> 而且它跟頁面查詢是同一句 —— 沒有多花一次 round-trip。代價是讀取的列數會隨那一頁
> 貼文的總反應數成長；在一個沒有計分板的 app 上這是小數字，真的變大再換成
> 「同一個交易裡維護的計數器」，**不要**換成放在旁邊的快取。
>
> 會漂移的計數就是 rule 8 說的那種看起來很有把握的假數字。

**檢舉與自動隱藏** —— 一個 `batch()`，不用再數 key，也不維護會漂移的 counter：

```sql
INSERT INTO reports (…) VALUES (…) ON CONFLICT DO NOTHING;
UPDATE posts SET hidden_at = ?now
  WHERE id = ?1 AND hidden_at IS NULL
    AND (SELECT COUNT(*) FROM reports WHERE post_id = ?1) >= ?threshold;
```

`reports` 的 primary key 是 `(post_id, reporter_id)`，所以同一個人重送不會新增列；
隱藏門檻直接數那些列，operator 之後看到的數量和當下做決定的是同一份真相。

### 2.6 其它讀取路徑

| 路由 | 現況 | 之後 |
|---|---|---|
| `GET /v1/posts/mine` | `authors/` 前綴 list + N 次 GET + N 次反應 list | 一句 `WHERE author_id = ?`。`authors/<userId>/<postId>` 索引整個不用存在 |
| `GET /v1/topics` | 3 次 list 上限，回 `sampled` | `GROUP BY topic ORDER BY AVG(heat) ASC` —— **完整**，`sampled` 永遠 false |
| `GET /v1/operator/hidden` | 掃 4000 個物件，回 `truncated` | `WHERE hidden_at IS NOT NULL` —— **完整** |
| `GET /v1/search` | 掃最近 **150** 則 | `LIKE` 掃熱窗（見下） |
| `DELETE /v1/account` | 有頁數上限，可能回 `complete: false` | 先查出 post id 清單，D1 `batch()` 刪索引，再批次刪 R2。**不再有截斷** |

**搜尋**：v1 用 `text LIKE ?q OR original_text LIKE ?q` 掃熱窗，**不做 FTS5**。

- 熱窗約 10 萬列，一次 `LIKE` 掃描約 10 萬列讀取 —— 佔 250 億額度的 0.0004%。
- SQLite 的 `unicode61` tokenizer 不切中文，FTS5 得靠 `trigram`，而 D1 有沒有開
  `trigram` 我**沒有確認**。`LIKE` 的語意跟現在的 `matchesText` 一模一樣，
  零風險，且涵蓋範圍從 150 則變成 10 萬則。FTS5 是熱窗變大之後的事。
- 回應欄位換掉：`scanned` / `scanTruncated` → `coveredSince`（涵蓋到哪個時間點）。
  畫面照實說「找了 <日期> 之後的貼文」。這比「只找了最近 150 則」誠實得多，
  也仍然沒有假裝搜了全部。
- ⚠️ **熱窗外的貼文搜不到。** 這是這個設計真正的代價，要寫在 UI 上。

**R2 內容的 Cache API**：貼文內文寫下去就不會再改（xrend 沒有編輯功能），
所以 `caches.default` 可以用長 TTL 快取，只在刪文時失效。冷貼文的 fallback
因此幾乎不花 Class B。

### 2.7 用量模型與帳單

假設：1000 DAU、每人每天 12 頁 feed、0.3 則貼文、2 次反應、0.5 次搜尋；
聯邦 ingest 每天 2000 則。

| 資源 | 用量 / 月 | 方案內含 | 帳單 |
|---|---|---|---|
| Workers Paid 固定費 | — | — | **$5.00** |
| Workers requests | ~1.1M | 10M | $0 |
| D1 rows read | ~55M | 25,000M | $0 |
| D1 rows written | ~0.2M | 50M | $0 |
| D1 storage | <0.5 GB | 5 GB | $0 |
| R2 Class A（只剩寫入） | ~70k | 1M | $0 |
| R2 Class B（冷 fallback） | ~0.3M | 10M | $0 |
| R2 storage | <1 GB | 10 GB | $0 |
| Gemini Flash | ~450 次 | — | ~$0.30 |
| | | **合計** | **~$5.30 / 月** |

對照現況的 ~$36/月。**驗收條件 1 達成，且留下 47% 餘裕。**

**第一個會撞到的天花板是 Workers requests**，約 **10,000 DAU**（10M/月）。
超出後是 $0.30/百萬 —— 10 萬 DAU 時約 $27/月。D1 的讀取列數要到約 **50 萬 DAU**
才變成瓶頸。

> 單價是 Cloudflare 公開價，流量假設是估的。上線後第一件事是拿真實數字回來
> 校正這張表，不要讓它變成一份沒人重算過的樂觀文件。

### 2.8 不變式與測試

| # | 不變式 | 測試 |
|---|---|---|
| A1 | feed 路徑上 R2 binding 零呼叫 | 用 spy bucket 斷言 |
| A2 | feed 路徑上 D1 查詢 ≤ 2 | 用 spy D1 斷言 |
| A3 | 並發反應不會漏算 | 同一則貼文 50 個併發 `PUT`，計數必須等於 `SELECT COUNT(*)` |
| A4 | 驅逐只清內文，不刪列 | 驅逐後 `SELECT COUNT(*) FROM posts` 不變 |
| A5 | `text IS NULL` 的貼文從 R2 拿得到內文 | 驅逐一則再讀 `GET /v1/posts/:id` |
| A6 | 發文中途失敗不會留下空白貼文 | 讓 D1 insert 失敗，斷言該貼文不出現在 feed |
| A7 | 刪帳號後該作者在 D1 和 R2 都沒有殘留 | 既有測試改寫 |
| A8 | 話題目錄與 operator 佇列不再回截斷旗標 | 塞超過舊上限的資料 |

`packages/core` 一行都不用改，`rank/recommend.ts` 也不用 —— 它是純函式，
只是候選改成來自 SQL。**這兩件事如果需要改，代表這個設計走偏了。**

### 2.9 遷移

現在是 15 個 commit、還沒收真實使用者。**沒有資料要遷移**，這是這件事最便宜的時刻。

- **Phase 1（熱路徑）**：`posts` / `reactions` / `post_topics` / `blocks` / `reports` / `users`
- **Phase 2**：搜尋、話題目錄、operator 佇列、刪帳號改寫
- **Phase 2b（後來新增的索引）**：聯邦來源與訂閱、連結帳號、OAuth state/app、
  followers。這些功能晚於本 spec 出現，但都會被 list / count / filter，照同一條分工原則
  進 D1；第三方 token 與 OAuth client secret 只存在 server-side table，永遠不進 wire。
- **Phase 3（可延後）**：passkey credentials、WebAuthn challenge、聯邦私鑰、聯邦 ingest
  去重 marker。它們都是用完整 key 直接讀寫、不參與排序或掃描；刪帳號仍要同時清 D1
  與 R2，所以 account deletion 必須保持「帳號列最後刪」的可重試順序。

Wrangler：

```jsonc
"d1_databases": [
  { "binding": "XREND_DB", "database_name": "xrend", "database_id": "…" }
]
```

Migration 用 `wrangler d1 migrations`，SQL 檔進 `apps/api/migrations/`。
本機 `wrangler dev` 會自己起一個 local D1，`bun run seed` 跟著改。

---

## 3. Part B：訂閱

### 3.1 賣什麼、不賣什麼

判斷準則，跟 rule 8 的「這張截圖會不會讓人以為我們知道其實不知道的事」對稱：

> **這個付費功能會不會讓付錢的人在別人的畫面上更大聲？
> 會不會靠把免費版做爛來製造價值？**
> 兩個都「不會」，才能賣。

**賣**：

- AI 降溫（Gemini Flash）—— 唯一每次使用都真的產生外部成本的功能
- 「幫忙付水費」的意思本身：訂閱同時是贊助站長

**不賣**（要寫在購買頁上，那一欄比「包含什麼」更重要）：

| ❌ | 為什麼 |
|---|---|
| 買曝光 / 推薦位 | 違反「互動數不是排序訊號」（排序器現在是手機上的 `packages/core/src/ranking.ts`） |
| 繞過降溫器 | 降溫器就是產品本身 |
| 解除宵夜模式 | 那條規則的意思是「伺服器說了算」 |
| 關掉水豚防捲 | 等於把使用者的時間賣回給使用者自己 |
| 訂閱者徽章 | 在一個沒有排行榜的地方造排行榜 |
| 廣告 | 商業模式的本體就是注意力 |

**價格**：NT$75 / 月，NT$750 / 年。低於 NT$50 人們懶得管理一個訂閱；
高於 NT$150 在一個沒有身分特權的產品上賣不動。

### 3.2 免費額度

**每月 5 次**，台北時間的月界，用完退回 `@repo/core` 的規則引擎。

扣額度的條件 —— **只有「模型真的產出了一份被採用的改寫」才扣**：

| 情況 | 扣額度？ |
|---|---|
| `heat.level === 'calm'`，`softenerFor` 根本沒呼叫模型（`ai/softener.ts:71`） | ❌ |
| 模型呼叫失敗 / gateway 掛掉 | ❌ |
| 模型輸出被 `acceptModelRewrite` 退回（空的、超長、比規則版還熱） | ❌ |
| 模型輸出被採用 | ✅ |

退回的時候使用者拿到的就是規則版，跟沒訂閱一樣 —— 為那個收費是收假的錢。

### 3.3 AI 降溫是一顆按鈕，不是自動的

**問題**：CLAUDE.md 的核心承諾是「compose 畫面的預覽跟伺服器實際存下來的字一模一樣」。
Client 端跑 `@repo/core` 的 `soften()` 做即時預覽；接上 Gemini 之後，
預覽是規則版、存下來的是 Gemini 版 —— **承諾就破了**。而如果改成每次打字都
debounce 呼叫伺服器，5 次額度打三個字就沒了。

**設計**：

1. **即時預覽**永遠是本機規則引擎，畫面標示 `softenedBy: 'rules'`。
2. 草稿不是 `calm` 時，出現一顆 **「用 AI 再軟一次」** 按鈕。
   免費用戶上面寫「還有 3 次」，訂閱者不顯示次數。
3. 按下去 → `POST /v1/soften` 跑真的引擎，回傳**確切**會被存下來的文字，
   外加一個簽章 token。
4. 發布時把 token 一起送出。伺服器驗 HMAC，直接採用那段文字，**不再呼叫一次模型**。

Token：`base64url(HMAC-SHA256(SESSION_SECRET, "<userId>.<sha256(原文)>.<sha256(降溫後)>.<exp>"))`，
15 分鐘有效。原文對不上就無效。無狀態、不用存、不用清。

一則貼文一次模型呼叫，而且預覽跟存下來的**可證明相同**。額度也因此變得可理解 ——
它是一個明確動作的計次，不是背景默默燒掉的東西。

### 3.4 API

```
GET  /v1/subscription
  → { status, expiresAt, aiQuota: { limit, used, remaining, resetsAt } }

POST /v1/soften                        （已存在，加上 token 與額度）
  ← { text, useAi?: boolean }
  → { text, changes, heat, residualHeat, engine, token?, quota? }

POST /v1/posts                          （既有，多一個欄位）
  ← { …, softenToken?: string }

POST /v1/subscription/refresh           requireSession
  ← {}                                  向 RevenueCat 重新對帳（還原購買、webhook 掉了）
  → { status, expiresAt }

POST /v1/subscription/notifications     無 session，驗 RevenueCat 的共享密鑰
  ← RevenueCat webhook event
```

`GEMINI_API_KEY` 沒設 ⇒ `useAi` 直接無效、按鈕不出現、額度不動。
跟 federation、passkey、operator 同一套邏輯：**沒設定就是沒有這個功能**，
不是一個壞掉的功能。

### 3.5 RevenueCat

台灣 storefront 的 app 內數位內容**必須**走 IAP。`apps/web` 的落地頁不能拿來繞 ——
那是美國儲位才有的例外。小型企業方案抽 15%，RevenueCat 在月追蹤營收 $2.5k 以下免費、
之後抽 1%。

**為什麼用 RevenueCat 而不是自己驗 StoreKit 2**：自己做要驗 Apple root CA 的 JWS 鏈、
檢查 `bundleId`、接 App Store Server Notifications V2 並自己處理重送語意。那是一大塊
安全關鍵程式碼，寫錯的後果是「訂閱狀態可以被偽造」。而且 Android 上線時整套要再寫一次。
代價是多一個第三方在授權路徑上 —— 用下面的規則把它關在籠子裡。

**`app_user_id` 就是 xrend 的 `userId`。**
App 拿到 session 之後立刻 `Purchases.logIn(userId)`。
**絕對不要讓 RevenueCat 自己配匿名 id** —— 那個 id 對應不回任何帳號，
webhook 進來就無處可放。

**三條伺服器端規則**：

1. **權益一律由 session 的 `userId` 解析，永遠不看 client 送來的 `app_user_id`。**
   這是 Sign in with Apple 那個 `aud` 檢查的等價物：RevenueCat 會誠實回答
   「這個 app_user_id 有沒有權益」，但「你是誰」不是它負責回答的問題。
2. **Webhook 要驗共享密鑰。** RevenueCat 在 dashboard 設一個 `Authorization` header，
   `POST /v1/subscription/notifications` 用常數時間比對。沒有這道檢查，
   任何人都能 POST「這個人訂閱了」。
3. **Webhook 是推送，不是唯一真相。** webhook 會掉。`POST /v1/subscription/refresh`
   直接打 RevenueCat REST API（`GET /v1/subscribers/<app_user_id>`，帶
   `REVENUECAT_SECRET_KEY`）重新對帳 —— 這同時就是「還原購買」按鈕的後端。

**要處理的事件**：`INITIAL_PURCHASE`、`RENEWAL`、`CANCELLATION`、`EXPIRATION`、
`BILLING_ISSUE`（→ `grace`）、`PRODUCT_CHANGE`、`TRANSFER`、`REFUND`。

**`TRANSFER` 是最容易漏的那個。** 同一個 Apple ID 在新 xrend 帳號上還原購買時，
RevenueCat 把收據從舊的 `app_user_id` 搬到新的。`original_txn_id` 的 UNIQUE 約束
會擋住第二次 INSERT —— 所以 TRANSFER 必須**先刪掉舊帳號那一列**再寫新的，
不然新帳號永遠拿不到權益，而舊的那個已經沒人用的帳號還掛著。

**`environment` 存下來**，`SANDBOX` 的訂閱在 production 不開權益。

**設定**（沒設就整組 404，跟 federation 同一套）：

```
REVENUECAT_SECRET_KEY       # REST API，wrangler secret
REVENUECAT_WEBHOOK_SECRET   # webhook 的 Authorization header，wrangler secret
REVENUECAT_ENTITLEMENT      # 權益 id，預設 'water_bill'
```

App 端是 `react-native-purchases`（Nitro 之外的原生模組，反正 MMKV 已經讓
Expo Go 跑不起來了，不增加限制）。

### 3.6 App

| 檔案 | 做什麼 |
|---|---|
| `app/settings/subscription.tsx` | 狀態、額度、購買、還原購買，以及「不包含什麼」那一欄 |
| `app/compose.tsx` | 「用 AI 再軟一次」按鈕 + 剩餘次數 |
| `libs/api/` | 新的路由（唯一發 request 的地方） |
| `libs/i18n/locales/zh-Hant.json` | 新 key 先進這裡，`en.json` 後補 |

UI 一律走 `components/themed/`，字串一律 `useT()`（rules 1–11）。

### 3.7 誠實性不變式

| # | 不變式 | 測試 |
|---|---|---|
| B1 | `softenedBy` 永遠等於實際跑的引擎 | 讓 Gemini 回一個會被退回的結果，斷言結果是 `'rules'` |
| B2 | 額度歸零後仍然發得了文 | 額度用完再發一篇，斷言 201 |
| B3 | 訂閱者的 `hot` 貼文照樣 422 | 見下 |
| B4 | 額度只在改寫被採用時才扣 | 四種情況各一個測試（§3.2 的表） |
| B5 | 沒有 `GEMINI_API_KEY` 時額度不動 | 斷言 `ai_quota` 沒有列被寫入 |
| B6 | Sandbox 訂閱不開 Production 功能 | 送一個 `environment: SANDBOX` 的 webhook，斷言權益沒開 |
| B7 | 訂閱狀態只由伺服器判定 | client 送 `isSubscriber: true` 或別人的 `app_user_id` 都不改變任何行為 |
| B8 | `TRANSFER` 會把權益搬走而不是卡住 | A 訂閱 → TRANSFER 給 B，斷言 A 失去、B 取得 |
| B9 | 未帶正確密鑰的 webhook 一律拒絕 | 缺 header、錯 header、空字串各一個測試 |

**B3 已經是結構上成立的，不要在重構時弄壞它。**
`routes/posts.ts:70` 檢查的是 `result.heat`，而 `heat` 在兩條路徑上都是
**原文**的熱度（`ai/softener.ts:50` 的 `heat: baseline.heat`）—— 不是改寫後的。
所以 AI 降溫在結構上救不了一篇 `hot` 的草稿，門檻在任何改寫之前。
**付費買的是改寫品質，不是通過門檻。** 加一個測試把這件事釘死。

**訂閱狀態的讀取是免費的。** `requireSession` 每個請求本來就會讀帳號紀錄
（`session.ts:133`，為了 `tokenEpoch`），所以 `users LEFT JOIN subscriptions`
是同一次查詢。不要為了訂閱檢查再加一次 round-trip。

---

## 4. 護欄（做完要寫進 CLAUDE.md）

訂閱制會產生一個新的誘因：**留住訂閱者**。而留存的標準做法就是拉高使用時間 ——
那正好是 `grind.ts` 在對抗的東西。趁還沒有錢的時候先寫死：

> **訂閱轉換率和留存率不是產品決策的訊號。**
> 不要因為訂閱者留存低就放寬水豚，不要因為 AI 降溫用得少就讓規則引擎變爛，
> 不要因為某個分類的訂閱轉換高就給它更多曝光。

以及：

> **D1 是索引，R2 是內容。** 會被查詢、計數、排序、過濾的東西進 D1；
> 只會被整份讀出來的內文留在 R2。`posts.text` 是有界快取，不是真相。
> 熱路徑（feed）必須是零次 R2 讀取 ——「D1 查完再去 R2 撈 20 次」不算修好。

---

## 5. 實作順序

| 階段 | 內容 | 驗收 |
|---|---|---|
| ~~A1~~ ✅ | D1 binding、migration、`users` + `posts` 的存取層 | 型別過、315 個測試綠 |
| ~~A2~~ ✅ | `reactions` + `blocks` + feed 兩段查詢 | 不變式 A1–A3 |
| ~~A3~~ ✅ | `post_topics`、`reports` | 不變式 A8 |
| ~~A4~~ ✅ | 熱窗驅逐 cron + R2 fallback（Cache API 仍未做） | 不變式 A4、A5 |
| ~~A5~~ ✅ | 搜尋改 `LIKE`，wire 欄位換成 `coveredSince` | 畫面照實說涵蓋範圍 |
| ~~A6~~ ✅ | 刪帳號：D1 關聯資料先清、貼文列與 R2 body 後清、帳號列最後清；不再有截斷成功 | 不變式 A7 |
| ~~A7~~ ✅ | 後來新增的 sources/subscriptions、linked accounts/OAuth、followers 搬進 D1 | 所有 list/count/filter 路徑零 R2 scan |

> **A1 的實際範圍比原本寫的大。** 這份 spec 寫在「聯邦訂閱」功能之前，那個功能又加了
> 第三個手工索引（`srcposts/<sourceId>/<postId>`）。既然 `putPost` 要改，那三個索引
> ——`authors/`、`srcposts/`、`fediverse/usernames/`——就一起變成欄位了，
> operator 佇列和 `/posts/mine` 也跟著搬完。後來新增、仍以 R2 key 模擬索引的
> topics、reports、sources/subscriptions、linked accounts/OAuth、followers 一併列為 A3/A7；
> 只有 Phase 3 明列的完整物件繼續留在 R2。
| **A✓** | **量測一次，回填 §2.7** | **驗收條件 1–4** |
| ~~B1~~ ✅ | `subscriptions` + `ai_quota` schema、`GET /v1/subscription` | 訂閱狀態搭 session 讀帳號那一次（`LEFT JOIN`），不加 round trip |
| ~~B2~~ ✅ | `softenerFor` 接額度、`POST /v1/soften` 的 token | 不變式 B1、B4、B5 |
| ~~B3~~ ✅ | 發文路徑吃 token | 不變式 B2、B3 |
| ~~B4~~ ✅ | RevenueCat webhook + `refresh` 對帳 | 不變式 B6、B7、B8、B9 |
| ~~B5~~ ✅ | App 的訂閱畫面與 compose 按鈕 | rules 1–11 |
| ~~B6~~ ✅ | 護欄寫進 CLAUDE.md | |

> **B1–B4 實作時定下來、上面沒寫死的事**（B5 要照這個接）：
>
> - **Token 的線上形式**是 `<exp>.<base64url(改寫)>.<base64url(HMAC)>` —— 改寫放在 token 裡，所以
>   `CreatePostInput` 只多 `softenToken` 一個欄位。HMAC 的字串前面多一個 `xrend-soften-v1.`，
>   跟用同一把 `SESSION_SECRET` 的 session token 做 domain separation。
> - **只有 `engine === 'gemini-flash'` 才發 token。** 規則版不需要：發文本來就會算出一樣的東西。
> - **發文路徑不再呼叫模型。** 沒 token／token 驗不過（過期、草稿改過、別的帳號）就是規則版，
>   回 201 而不是錯誤，`softenedBy` 照實寫 `rules`。
> - **`POST /v1/soften` 的 `quota` 只在有 Gemini 時出現**，app 用它決定要不要畫按鈕。
>   `GET /v1/subscription` 的 `aiQuota` 在沒 Gemini 時是 `null`；訂閱者的 `limit`／`remaining` 是 `null`（不顯示次數）。
> - **免費額度不依賴 RevenueCat。** 有 Gemini 沒 RevenueCat 的 instance 一樣每人每月 5 次，
>   只是 `/v1/subscription` 404、沒東西可買。
> - **`status` 多一個 `none`**（從沒訂過）。過期判斷在讀的時候做，漏掉的 EXPIRATION 不會變成免費的一個月。
> - **「production」怎麼認**：新增 `REVENUECAT_ALLOW_SANDBOX`，沒設（production 的唯一正確值）
>   SANDBOX 就是 `none`；staging／本機才設 `true`，不然 TestFlight 根本測不了。
> - **REFUND**：RevenueCat 實際上把退款送成 `CANCELLATION` + `cancel_reason: CUSTOMER_SUPPORT`，
>   兩種寫法都當 `revoked`。一般的 `CANCELLATION`（關掉自動續訂）付到哪天就 active 到哪天。
>
> **B5 實作時定下來的事**（`apps/mobile/libs/subscription/`）：
>
> - **按鈕只給 `warm`。** `hot` 草稿一樣只有「算了啦」—— 伺服器對 hot 草稿照樣會跑模型、扣額度，
>   但那篇永遠發不出去，所以 app 不畫這顆按鈕。
> - **App 怎麼知道有沒有 AI**：compose 開啟時送一次 `POST /v1/soften { text: '' }`（不帶 `useAi`，
>   不花額度、不送草稿），看回應有沒有 `quota`。上一次的答案存 MMKV，第一幀就畫得出來。
> - **token 在客戶端提早 30 秒視為過期。** 發布時過期就不發，預覽換回規則版並說明，讓作者看過再按一次 ——
>   不然會是「畫面寫 AI、存下來是規則」。
> - **這個站有 RevenueCat 但沒有 Gemini 時不賣。** 唯一在賣的東西不存在，收錢就是收假的錢。
> - RevenueCat 用 `configure({ appUserID })` 一開始就帶 userId，之後換帳號才 `logIn`；訪客從不 configure。
>   登出時 `logOut()` 會讓 SDK 自己換一個匿名 id —— 那是它 API 的行為，但買東西前一定先確認
>   SDK 的 id 等於 session 的 userId，對不上就不賣。

**A✓ 是一道閘。** 成本沒有實際量測到位之前不要開始 B —— B 的意義本來就建立在
「A 之後每個新使用者的邊際成本接近零」上面。

---

## 6. 未決 / 待驗證

1. **D1 的 location hint。** 台灣優先 ⇒ primary 放亞洲。要確認 D1 目前開放哪些
   區域，以及要不要開 read replication。
2. **FTS5 的 `trigram` tokenizer 在 D1 上可不可用。** v1 不依賴它（用 `LIKE`），
   但熱窗長大之後會需要。一個 spike 就能確認。
3. **熱窗參數的初值。** 180 天 / 400k 列是推算出來的，不是量出來的。ingest 跑一週
   之後回來調。
4. **`TopicDirectoryResponse.sampled` 要不要從 wire schema 拿掉。** 拿掉是 breaking
   change，但現在還沒有真實 client。要趁早。
5. **舊貼文的搜尋。** 熱窗外搜不到，這是這個設計真正的代價。要不要為「自己的貼文」
   保留更長的索引窗，是一個獨立決定。
6. **年繳定價與 Apple 抽成後的實收**，以及小型企業方案的申請時點。
