<script lang="ts">
  import { DEVELOPER_NOTES, PUBLIC_ENDPOINTS } from '$lib/developers';
  import { absolute, SITE } from '$lib/site';

  const title = 'xrend 開發者與 AI 代理 — 公開 API';
  const description =
    'xrend 不需要帳號就能呼叫的讀取 API、速率限制與使用規則，以及給 AI 代理的 llms.txt、Markdown 與 API catalog 入口。';

  /** Inline `code` in the notes, without pulling in a Markdown renderer. */
  const withCode = (text: string) =>
    text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="description" content={description} />
  <meta property="og:type" content="article" />
  <meta property="og:title" content={title} />
  <meta property="og:description" content={description} />
</svelte:head>

<div class="container dev">
  <p class="eyebrow">給開發者與 AI 代理</p>
  <h1>公開 API</h1>
  <p class="lead">
    xrend 的 API 和這個網站是同一個網域（<code>{SITE.origin}</code>）上的同一個 Cloudflare
    Worker。下面是不需要帳號就能呼叫的讀取路由。
  </p>

  <div class="table-wrap">
    <table>
      <thead><tr><th scope="col">Method</th><th scope="col">Path</th><th scope="col">做什麼</th></tr></thead>
      <tbody>
        {#each PUBLIC_ENDPOINTS as e}
          <tr>
            <td><span class="method">{e.method}</span></td>
            <td><code>{e.path}</code></td>
            <td>{e.what}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <h2>注意事項</h2>
  <ul>
    {#each DEVELOPER_NOTES as note}<li>{@html withCode(note)}</li>{/each}
  </ul>

  <h2>機器可讀的入口</h2>
  <div class="grid">
    <a class="card link" href="/.well-known/api-catalog">
      <strong>API catalog</strong><span>RFC 9727 linkset，指向這一頁與健康檢查。</span>
    </a>
    <a class="card link" href="/llms.txt">
      <strong>llms.txt</strong><span>給語言模型的網站索引。</span>
    </a>
    <a class="card link" href="/llms-full.txt">
      <strong>llms-full.txt</strong><span>介紹頁與這一頁的完整 Markdown。</span>
    </a>
    <a class="card link" href="/developers.md">
      <strong>developers.md</strong><span>這一頁的 Markdown 版本。</span>
    </a>
  </div>

  <p class="meta">
    <code>robots.txt</code> 的 Content-Signal 是 <code>search=yes, ai-input=yes, ai-train=no</code>：
    歡迎引用這些頁面回答問題，但請不要拿來訓練。<code>/v1/</code> 與 <code>/ap/</code> 不開放爬取
    —— 那裡是別人寫下的字。完整位址：<a href={absolute('/robots.txt')}>{absolute('/robots.txt')}</a>
  </p>
</div>

<style>
  .dev {
    max-width: 58rem;
    padding-top: 2.5rem;
  }
  .eyebrow {
    margin: 0 0 0.4rem;
    font: 600 0.82rem/1.4 var(--font-rounded);
    letter-spacing: 0.08em;
    color: var(--accent-strong);
  }
  h1 {
    font: 800 clamp(2rem, 5vw, 2.8rem) / 1.25 var(--font-rounded);
    margin: 0 0 1rem;
  }
  .table-wrap {
    overflow-x: auto;
    border-radius: 24px;
    border: 1px solid var(--border);
    background: var(--bg-2);
    margin: 2rem 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    min-width: 38rem;
  }
  th,
  td {
    text-align: left;
    padding: 0.85rem 1.1rem;
    vertical-align: top;
    line-height: 1.6;
    font-size: 0.95rem;
  }
  thead th {
    font: 600 0.82rem/1.4 var(--font-rounded);
    color: var(--text-3);
    border-bottom: 1px solid var(--border);
  }
  tbody tr + tr td {
    border-top: 1px solid var(--border);
  }
  td {
    color: var(--text-2);
  }
  td code {
    white-space: nowrap;
  }
  .method {
    display: inline-block;
    padding: 0.05rem 0.55rem;
    border-radius: 9999px;
    background: var(--accent-soft);
    color: var(--text);
    font: 600 0.8rem/1.6 var(--font-rounded);
  }
  a.link {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    text-decoration: none;
    margin: 0;
    transition: background-color 160ms ease;
  }
  a.link:hover {
    background: var(--bg-3);
  }
  a.link span {
    color: var(--text-2);
    font-size: 0.92rem;
  }
  .meta {
    margin-top: 2rem;
  }
</style>
