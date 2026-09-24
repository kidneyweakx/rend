/**
 * Facts about the site itself, in one place so the HTML, the Markdown twins,
 * llms.txt, the sitemap and the JSON-LD cannot disagree about them.
 */
export const SITE = {
  origin: 'https://xrend.app',
  name: 'xrend',
  nameZh: '軟',
  tagline: 'Threads 太脆容易碎，來 xrend 這裡軟爛一下。',
  description:
    'xrend（軟）是為聯邦宇宙而生的瀏覽器，也是反炎上的社群 App：讀 Mastodon、Misskey 等站台的公開貼文並先降溫，沒有讚、沒有轉發、沒有排行榜，晚上 11 點之後只准聊食物，滑太久會有水豚叫你去喝水。',
  email: 'gm@xrend.app',
  /** Bump when the landing copy changes; it is the `lastmod` crawlers see. */
  updated: '2026-09-24',
  /**
   * `null` until there is a real listing. The page renders an App Store badge
   * only when this is set — a badge pointing at a search page or a guessed id
   * would be the one link on the page that lies.
   */
  appStoreUrl: null as string | null,
  /** Same rule for the source repository. */
  repoUrl: null as string | null,
} as const;

export const absolute = (path: string): string => new URL(path, SITE.origin).toString();

/**
 * Every prerendered HTML page, for the sitemap and llms.txt.
 *
 * `updated` is the date the page's own words last changed — the legal pages
 * print theirs, so the sitemap repeats that rather than claiming today.
 */
export const PAGES = [
  { path: '/', title: 'xrend — 為聯邦宇宙而生的瀏覽器', md: '/index.md', updated: SITE.updated },
  { path: '/developers', title: '開發者與 AI 代理', md: '/developers.md', updated: SITE.updated },
  { path: '/support', title: '支援與常見問題', md: null, updated: '2026-08-04' },
  { path: '/privacy', title: '隱私政策', md: null, updated: '2026-08-04' },
  { path: '/terms', title: '使用條款', md: null, updated: '2026-08-04' },
] as const;
