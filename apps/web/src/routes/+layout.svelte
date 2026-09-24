<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import Logo from '$lib/ui/Logo.svelte';
  import { absolute, PAGES, SITE } from '$lib/site';

  let { children } = $props();

  // The landing page and the developer page lay out their own width; the
  // policy pages keep the 44rem reading measure they were written for.
  const wide = $derived(page.route.id === '/' || page.route.id === '/developers');
  const current = $derived(PAGES.find((p) => p.path === page.url.pathname));
</script>

<svelte:head>
  <link rel="canonical" href={absolute(page.url.pathname)} />
  {#if current?.md}
    <link rel="alternate" type="text/markdown" href={current.md} />
  {/if}
  <link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt" />
  <link rel="sitemap" type="application/xml" href="/sitemap.xml" />
  <meta name="theme-color" content="#fbf6f0" media="(prefers-color-scheme: light)" />
  <meta name="theme-color" content="#17120e" media="(prefers-color-scheme: dark)" />
  <meta property="og:site_name" content={SITE.name} />
  <meta property="og:locale" content="zh_TW" />
  <meta property="og:url" content={absolute(page.url.pathname)} />
  <meta property="og:image" content={absolute('/og.png')} />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<a class="skip" href="#main">跳到內容</a>

<header class="site">
  <div class="pill">
    <a class="brand" href="/" aria-label="xrend 首頁">
      <Logo size={30} />
      <span>xrend <small>軟</small></span>
    </a>
    <nav class="site" aria-label="主要">
      <a class="wide-only" href="/#fediverse">聯邦宇宙</a>
      <a class="wide-only" href="/#rules">四條規則</a>
      <a class="wide-only" href="/#tour">完整介面</a>
      <a class="wide-only" href="/#cups">杯子</a>
      <a href="/#faq">常見問題</a>
      <a href="/support" class="cta">支援</a>
    </nav>
  </div>
</header>

<main id="main" class:prose={!wide}>
  {@render children()}
</main>

<footer class="site">
  <div class="container">
    <div class="cols">
      <section>
        <a class="brand" href="/"><Logo size={26} /> <span>xrend <small>軟</small></span></a>
        <p class="meta">{SITE.tagline}</p>
      </section>
      <section>
        <h2>產品</h2>
        <ul>
          <li><a href="/#fediverse">聯邦宇宙瀏覽器</a></li>
          <li><a href="/#rules">四條規則</a></li>
          <li><a href="/#tour">完整介面</a></li>
          <li><a href="/#cups">杯子配方</a></li>
          <li><a href="/#faq">常見問題</a></li>
        </ul>
      </section>
      <section>
        <h2>說明</h2>
        <ul>
          <li><a href="/support">支援</a></li>
          <li><a href="/privacy">隱私政策</a></li>
          <li><a href="/terms">使用條款</a></li>
          <li><a href="mailto:{SITE.email}">{SITE.email}</a></li>
        </ul>
      </section>
      <section>
        <h2>給開發者與 AI</h2>
        <ul>
          <li><a href="/developers">公開 API</a></li>
          <li><a href="/llms.txt">llms.txt</a></li>
          <li><a href="/index.md">這一頁的 Markdown</a></li>
          <li><a href="/.well-known/api-catalog">API catalog</a></li>
        </ul>
      </section>
    </div>
    <p class="fine">xrend · 沒有讚、沒有轉發、沒有排行榜 · 最後更新 {SITE.updated}</p>
  </div>
</footer>
