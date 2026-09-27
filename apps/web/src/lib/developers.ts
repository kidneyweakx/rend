/**
 * The public, unauthenticated half of the API — what an agent or a curious
 * developer can call without an account. Rendered at /developers and
 * /developers.md, and linked from /.well-known/api-catalog as `service-doc`.
 *
 * Deliberately short. Everything that needs a session is left to the README:
 * listing it here would invite agents to try routes that will only 401.
 */
export interface Endpoint {
  method: 'GET' | 'POST';
  path: string;
  what: string;
}

export const PUBLIC_ENDPOINTS: Endpoint[] = [
  { method: 'POST', path: '/v1/feed/candidates', what: '給裝置端排序用的候選貼文（following／channels／explore 三條資料軌），附每一則的供應理由。' },
  { method: 'GET', path: '/v1/topics', what: '話題目錄，按軟度排 —— 越吵的越後面。不是熱門榜。' },
  { method: 'GET', path: '/v1/topics/:topic?cursor=&limit=', what: '單一話題的貼文，新到舊的供應順序。伺服器不排序。' },
  { method: 'GET', path: '/v1/search?q=', what: '搜尋貼文與話題。回應帶 coveredSince，照實說明搜尋涵蓋的日期範圍。' },
  { method: 'GET', path: '/v1/sources/:id/posts', what: '某個聯邦來源（站台標籤或帳號）進來的貼文。只限本站已經在讀的來源。' },
  { method: 'GET', path: '/v1/directory/servers', what: '聯邦站台目錄，代理 FediDB，照他們的順序、不重排。' },
  { method: 'GET', path: '/health', what: '存活檢查。' },
];

export const DEVELOPER_NOTES = [
  '伺服器不排序任何東西，只負責供應；排序在手機上做。舊的 `GET /v1/feed`（伺服器排好的一頁）已經移除，會回 `410 gone`，請改用 `POST /v1/feed/candidates`。',
  '所有讀取路由都有速率限制（每分鐘數十次等級）。請不要拿它當爬蟲來源 —— 內文屬於寫下它們的人。',
  '搜尋每分鐘只給 3 次。',
  '每則貼文帶 `softenedBy`（none／rules／gemini-flash），照實說明是誰改寫的；`originalText` 是原文。',
  '宵夜模式由伺服器判斷：台北時間深夜，feed、話題與來源頁只會回食物分類（回應的 `mode` 是 `night_snack`）。',
  '聯邦貼文的 `remote.url` 指向原站正本，引用時請連回去。',
  '沒有 OpenAPI 文件。型別的唯一來源是 `packages/core/src/schemas.ts`（valibot）。',
];
