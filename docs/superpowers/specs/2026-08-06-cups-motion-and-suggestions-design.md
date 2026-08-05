# 杯子頁面的手感、配方說明與加料提示設計

日期：2026-08-06

## 背景

目前 `apps/mobile/app/(tabs)/cups.tsx` 已有杯子、draft recipe、甜度／冰量、加料與本機預覽，但編輯器仍偏向表單：杯子本體不可見，套用時只讓配方區左右晃；甜度與冰量只顯示名稱；新增加料的第一步是要求使用者自己填 target。這與杯子 spec 的「一杯」心智、手搖動畫與 suggestion 原則不一致。

本次只改手機端杯子頁，不改 candidate API、server ranker 或杯子 schema。所有推薦仍在裝置端完成，並沿用真實 local reservoir 與 `@repo/core` 的既有資料模型。

## 已決定的互動方向

### 動畫個性

已用 visual companion 比較三種方向，使用者選擇 C「實體搖晃」：

1. 柔和呼吸：適合安靜的狀態變化，但不足以表達「手搖」。
2. 輕快回彈：有玩具感，但每個選項都動會讓頻繁編輯變吵。
3. 實體搖晃：只在成功套用 recipe 時讓杯體、吸管與配料一起動；一般選擇仍保持立即回應。

採用第 3 項。動畫的語意是「draft 已成為 active recipe」，不是等待運算或裝飾 loading。

### 加料提示來源

使用者接受推薦方案：優先使用目前本機候選貼文中實際存在的 topic 與作者；沒有可用候選時，退回 `@repo/core` 已定義的安全 `SUGGESTED_TOPICS` 起始詞彙。推薦清單會排除這杯已有的 `(kind, normalized target)`，最多顯示少量選項，不做熱門度或使用行為排序。

點選建議立即建立 `createdBy: 'accepted_suggestion'` 的 topping。自訂輸入保留在「自己建立」的次級入口，避免阻塞主要流程；它仍走既有 schema 與 duplicate／replace flow。

## 方案與取捨

### 方案 A：只在現有控制上補微動畫

保留目前表單，為選項與按鈕加 press scale，套用時繼續搖整個 recipe 區。改動最小，但杯子頁仍沒有「杯體」，也無法讓動畫表達配料被搖動。

### 方案 B：用全螢幕 modal 做調飲儀式

每次套用先進入獨立搖飲畫面，完成後返回。戲劇性強，但增加導航與等待感，和 spec 的 draft 先寫入、成功後即時回饋不合，並使頻繁調整變重。

### 方案 C：頁內杯體 + 成功時的局部實體動畫（採用）

新增可讀的頁內杯體元件，讓 draft 的 topping label 直接出現在杯中；套用成功後只動畫杯體、吸管與配料。選項只保留短 press feedback，選取不播放完整動畫。這能用最小的新增元件表達產品意圖，並符合 Emil 的「動畫要有目的、頻繁動作要克制」原則。

## UI 結構

`CupEditor` 的主要順序調整為：

1. 最多兩杯的 switcher。
2. 杯名與版本。
3. `CupVisual`：杯體、吸管、0–5 顆有 label 的加料球，以及目前甜度／冰量的人話摘要。
4. 未完成 draft 的恢復提示。
5. 甜度五段與冰量四段。每個控制仍以短 label 為主；控制下方顯示目前所選級距的完整影響說明，避免把五段說明全部擠進按鈕。
6. 加料球與「加一個料」。加料 sheet 第一層是 app 提示；自訂輸入收在次級入口。
7. 由 draft 真實欄位組成的摘要。
8. 來自 local reservoir 的 preview，維持 loading／ready／empty／error 誠實狀態。
9. 套用 CTA。

甜度的說明會明確表達探索主動程度：無糖偏向明確 Following／已訂閱頻道，半糖讓熟人、頻道與探索均衡，全糖偏 discovery 但仍受 server 與 hard filter 底線限制。冰量的說明會明確表達篇幅偏好：多冰偏短、正常冰混合、少冰降低長文 penalty、去冰不施加長文 penalty。這些文字只描述既有 ranker 行為，不新增排序規則。

## 元件與資料流

### `CupVisual`

新增 `apps/mobile/components/cups/CupVisual.tsx`，只負責視覺與 motion：

- props 收 `toppings`、甜度／冰量摘要、`feedbackToken`、成功狀態文字。
- token 變化代表 `applyRecipe` 已完成並且 active state 已寫入；元件以 `useEffect` 開始 animation。
- 一般 motion 約 350–500ms：短 anticipation，左右 2–3 次 translate＋rotate，配料延遲少量 follow-through，再以低 bounce spring settle。
- 只改 transform／opacity；新的 token 會覆蓋正在執行的 Reanimated animation，不排隊。
- `useReducedMotion()` 時不做位移，只播放約 150ms crossfade，並顯示「已搖好」。
- 所有杯體色彩來自 `useTheme()`；重要文字使用 `ThemedText` 並可被 screen reader 讀到。

### `CupEditor`

- `apply()` 維持現有順序：先呼叫 `applyRecipe`、再原子 `onSaveState`，成功後清 draft；最後遞增 `feedbackToken`。任何失敗都不遞增 token、不播放 success feedback。
- 移除目前搖動整個 recipe 區的 shared value；套用 feedback 的 motion 轉交 `CupVisual`。
- 從 `preview.posts` 建立建議資料。topic 使用 `kind: 'semantic'`、`target: post.topics[i]`；作者使用 `kind: 'person'`、`target: post.author.id`、`label: post.author.handle`。同一 target 去重，先取有限數量。
- 沒有 ready 的可用候選時使用 `SUGGESTED_TOPICS`，並在 UI 明示這是 app 起始提示而非目前貼文統計。

### `ToppingAddSheet`

- 接收已整理好的 suggestions，第一層使用 `ThemedButton` chip 直接加入。
- 若 suggestion 是本機候選衍生，顯示「來自本機候選」的說明；若是 fallback，顯示「app 起始提示」。不顯示虛構數量、熱門度或推薦分數。
- 提示選完即關閉 sheet；duplicate 開既有 topping，滿五顆走現有 replace flow。
- `自己建立` 才展開既有 kind／target／label 表單；自訂資料標成 `createdBy: 'user'`。

### `ChoiceSection`

- 保留 `SWEETNESS_LEVELS`、`ICE_LEVELS` 作為唯一選項來源。
- 增加 `help`、每個值的 description 與 accessibility value；screen reader 讀到例如「半糖，推薦主動程度 50%」。
- 每個選項只做 0.97 press scale，不做選取後的大幅跳動；選擇仍立即更新 draft。

## 錯誤與空狀態

- draft／active schema、save error、preview loading／empty／error 的既有行為不變。
- preview 沒有資料不渲染假貼文；加料 sheet 只顯示明確標為 app 起始提示的固定詞彙。
- apply 失敗保留舊 active recipe，不增加 feedback token，也不顯示「已搖好」。
- suggestion duplicate／第六顆由 `@repo/core` transition 決定，不在 UI 另寫一套規則。

## 測試與驗收

- 新增 pure suggestion helper 測試：從 posts 提取 topic／作者、去重、排除既有 topping、無候選時使用固定起始詞彙。
- 新增／調整 UI 行為檢查：點擊甜度／冰量後可看到對應完整說明；apply 成功才增加 feedback token；reduced motion 顯示 crossfade 路徑；suggestion 點擊建立 accepted suggestion；custom flow 仍建立 user topping；五顆時仍進 replace flow。
- 驗收不要求任何 network request：切杯、改 draft、套用 recipe、選 app suggestion 都只用本機資料。
- 完成前執行 repo 規定的 `bun run check-types && bun run test`，並對動畫檔做一次 `review-animations` 品質檢查。
