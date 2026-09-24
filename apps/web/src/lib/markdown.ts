/**
 * Markdown renderings of the same content the HTML pages are built from.
 *
 * Served as prerendered files (`/index.md`, `/developers.md`, `/llms.txt`,
 * `/llms-full.txt`) and advertised with `rel="alternate" type="text/markdown"`
 * in both the HTML head and the `Link` header — so an agent can take clean text
 * instead of scraping mockups that are, by design, pictures of an app.
 */
import {
  categories,
  COMPARE,
  CUP,
  DEFINITION,
  FAQ,
  FEDIVERSE,
  hotDemo,
  NO_LIST,
  reactions,
  RULES,
  softenDemo,
} from './content';
import { DEVELOPER_NOTES, PUBLIC_ENDPOINTS } from './developers';
import { absolute, PAGES, SITE } from './site';

const lines = (...parts: Array<string | string[] | false>) =>
  parts
    .flatMap((part) => (part === false ? [] : Array.isArray(part) ? part : [part]))
    .join('\n');

export function landingMarkdown(): string {
  return lines(
    `# xrend（${SITE.nameZh}）— 為聯邦宇宙而生的瀏覽器`,
    '',
    `> ${SITE.tagline}`,
    '',
    DEFINITION,
    '',
    `- 網站：${SITE.origin}`,
    `- 平台：iOS`,
    `- 聯絡：${SITE.email}`,
    `- 最後更新：${SITE.updated}`,
    '',
    `## ${FEDIVERSE.title}`,
    '',
    FEDIVERSE.lead,
    '',
    '### 一個來源怎麼變成你 feed 裡的貼文',
    '',
    FEDIVERSE.steps.map((step, i) => `${i + 1}. **${step.title}**：${step.body}`),
    '',
    '### 兩種來源',
    '',
    FEDIVERSE.kinds.map((kind) => `- **${kind.name}**（${kind.example}）：${kind.what}`),
    '',
    '### 實測過的站台軟體',
    '',
    '| 軟體 | 訂標籤 | 訂帳號 | 備註 |',
    '|---|---|---|---|',
    FEDIVERSE.servers.map((row) => `| ${row.software} | ${row.tag} | ${row.actor} | ${row.note} |`),
    '',
    '### 讀進來的規則',
    '',
    FEDIVERSE.rules.map((rule) => `- ${rule}`),
    '',
    '### 寫出去',
    '',
    FEDIVERSE.write.map((line) => `- ${line}`),
    '',
    `> ${FEDIVERSE.limits}`,
    '',
    '## 四條規則',
    '',
    RULES.flatMap((rule) => [
      `### ${rule.kicker.replace(/^\d+ · /, '')}：${rule.title}`,
      '',
      rule.lead,
      '',
      ...rule.points.map((point) => `- ${point}`),
      '',
    ]),
    '### 降溫器實際的輸出',
    '',
    '以下由 `@repo/core` 的 `soften()`／`analyzeHeat()` 在網站建置時實際算出，不是手打的：',
    '',
    `- 原文：「${softenDemo.input}」`,
    `- 熱度：${softenDemo.level}（${softenDemo.score.toFixed(2)}），偵測到 ${softenDemo.signals.map((s) => `${s.label}「${s.match}」`).join('、')}`,
    `- 降溫後：「${softenDemo.output}」（引擎：${softenDemo.engine}）`,
    '',
    `- 原文：「${hotDemo.input}」`,
    `- 熱度：${hotDemo.level}（${hotDemo.score.toFixed(2)}），偵測到 ${hotDemo.signals.map((s) => `${s.label}「${s.match}」`).join('、')}`,
    '- 結果：沒有發布按鈕，只有「算了啦」。',
    '',
    '## xrend 不做的事',
    '',
    NO_LIST.map((item) => `- **沒有${item.label}**：${item.why}`),
    '',
    '## 跟一般社群 App 的差別',
    '',
    '| | 一般社群 App | xrend |',
    '|---|---|---|',
    COMPARE.map((row) => `| ${row.aspect} | ${row.typical} | ${row.xrend} |`),
    '',
    `## ${CUP.title}`,
    '',
    CUP.lead,
    '',
    '| | 控制什麼 | 選項 | 備註 |',
    '|---|---|---|---|',
    CUP.parts.map((part) => `| ${part.name} | ${part.what} | ${part.levels.join('、')} | ${part.note} |`),
    '',
    CUP.local.map((point) => `- ${point}`),
    '',
    '## 能發什麼',
    '',
    categories.map((category) => `- ${category.emoji} ${category.label}`),
    '',
    `反應只有三種：${reactions.map((r) => `${r.emoji} ${r.label}`).join('、')}。`,
    '',
    '## 常見問題',
    '',
    FAQ.flatMap((item) => [`### ${item.q}`, '', item.a, '']),
    '## 其他頁面',
    '',
    PAGES.filter((page) => page.path !== '/').map(
      (page) => `- [${page.title}](${absolute(page.md ?? page.path)})`
    ),
    ''
  );
}

export function developersMarkdown(): string {
  return lines(
    '# xrend 開發者與 AI 代理',
    '',
    `xrend 的 API 和網站是同一個網域（${SITE.origin}）上的同一個 Cloudflare Worker。以下是不需要帳號就能呼叫的讀取路由。`,
    '',
    '| Method | Path | 做什麼 |',
    '|---|---|---|',
    PUBLIC_ENDPOINTS.map((e) => `| \`${e.method}\` | \`${e.path}\` | ${e.what} |`),
    '',
    '## 注意事項',
    '',
    DEVELOPER_NOTES.map((note) => `- ${note}`),
    '',
    '## 機器可讀的入口',
    '',
    `- API catalog（RFC 9727）：${absolute('/.well-known/api-catalog')}`,
    `- llms.txt：${absolute('/llms.txt')}`,
    `- 全文 Markdown：${absolute('/llms-full.txt')}`,
    `- Sitemap：${absolute('/sitemap.xml')}`,
    ''
  );
}

/** https://llmstxt.org — a title, a one-line summary, then sections of links. */
export function llmsTxt(): string {
  return lines(
    `# xrend（${SITE.nameZh}）`,
    '',
    `> ${SITE.description}`,
    '',
    DEFINITION,
    '',
    '## 產品',
    '',
    `- [xrend 介紹（Markdown）](${absolute('/index.md')}): 聯邦宇宙怎麼讀、四條規則、杯子配方、常見問題`,
    `- [支援與常見問題](${absolute('/support')}): 發不出去、宵夜模式、水豚、換手機、刪帳號`,
    '',
    '## 開發者',
    '',
    `- [公開 API（Markdown）](${absolute('/developers.md')}): 不需帳號的讀取路由與使用注意事項`,
    `- [API catalog](${absolute('/.well-known/api-catalog')}): RFC 9727 linkset`,
    '',
    '## Optional',
    '',
    `- [隱私政策](${absolute('/privacy')})`,
    `- [使用條款](${absolute('/terms')})`,
    `- [全文](${absolute('/llms-full.txt')})`,
    ''
  );
}

export function llmsFullTxt(): string {
  return `${landingMarkdown()}\n---\n\n${developersMarkdown()}`;
}

export const markdownResponse = (body: string, type = 'text/markdown') =>
  new Response(body, { headers: { 'content-type': `${type}; charset=utf-8` } });
