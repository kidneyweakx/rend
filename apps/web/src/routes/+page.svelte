<script lang="ts">
  /**
   * xrend.app — the landing page.
   *
   * Zero client JavaScript (`csr = false` in +layout.ts). The theme switcher in
   * the tour is radio inputs and `:has()`, the FAQ is <details>, and the
   * mockups are markup drawn at the app's own point sizes. Every sentence comes
   * from $lib/content, which /index.md and /llms-full.txt render too.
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
    NUMBERS,
    reactions,
    RULES,
    softenDemo,
  } from '$lib/content';
  import { absolute, SITE } from '$lib/site';
  import Phone from '$lib/ui/Phone.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Feed from '$lib/screens/Feed.svelte';
  import Compose from '$lib/screens/Compose.svelte';
  import Cups from '$lib/screens/Cups.svelte';
  import Search from '$lib/screens/Search.svelte';
  import Night from '$lib/screens/Night.svelte';
  import CapybaraLock from '$lib/screens/CapybaraLock.svelte';
  import Settings from '$lib/screens/Settings.svelte';
  import Violent from '$lib/screens/Violent.svelte';
  import Sources from '$lib/screens/Sources.svelte';

  const title = `xrend（軟）— 為聯邦宇宙而生的瀏覽器｜${SITE.tagline}`;

  // Structured data for answer engines. No `offers`, no `aggregateRating`:
  // there is no price or rating to report yet, and inventing either to earn a
  // rich result is the rule-8 kind of number.
  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'MobileApplication',
      name: 'xrend',
      alternateName: ['軟', 'xrend 軟'],
      description: SITE.description,
      operatingSystem: 'iOS',
      applicationCategory: 'SocialNetworkingApplication',
      keywords: 'Fediverse, ActivityPub, Mastodon, Misskey, 聯邦宇宙, 反炎上, 降溫器',
      inLanguage: ['zh-Hant', 'en'],
      url: SITE.origin,
      ...(SITE.appStoreUrl ? { downloadUrl: SITE.appStoreUrl } : {}),
      featureList: RULES.map((rule) => `${rule.title}：${rule.lead}`),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'xrend',
      url: SITE.origin,
      inLanguage: 'zh-Hant',
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: FAQ.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    },
  ];
  const ldScript = `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</` + 'script>';

  const accents = [
    { id: 'milk', label: '奶茶', hex: '#C89F7B' },
    { id: 'cloud', label: '雲朵', hex: '#8FB3D9' },
    { id: 'matcha', label: '抹茶', hex: '#9BB98A' },
    { id: 'taro', label: '芋頭', hex: '#B39BD0' },
  ];
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="description" content={SITE.description} />
  <meta property="og:type" content="website" />
  <meta property="og:title" content={title} />
  <meta property="og:description" content={SITE.description} />
  <link rel="alternate" hreflang="zh-Hant" href={absolute('/')} />
  {@html ldScript}
</svelte:head>

<!-- ─────────────── Hero ─────────────── -->
<section class="hero container">
  <div class="hero-copy">
    <p class="kicker"><span class="dot"></span> 聯邦宇宙瀏覽器 · iOS</p>
    <h1>
      <span class="line">Threads 太脆容易碎，</span>
      <span class="line">來 xrend 這裡<span class="soft">軟爛</span>一下。</span>
    </h1>
    <p class="lead">
      xrend 是為聯邦宇宙而生的瀏覽器：從 Mastodon、Misskey、matters.town 讀你挑的站台和帳號，
      先降溫、再端上來，原文永遠一鍵可回。沒有讚、沒有轉發、沒有排行榜 —— 不是還沒做，是刻意不做。
    </p>
    <div class="ctas">
      {#if SITE.appStoreUrl}
        <a class="btn" href={SITE.appStoreUrl}>在 App Store 下載</a>
      {:else}
        <a class="btn" href="#tour">看看完整介面 <Icon name="arrow" size={18} /></a>
      {/if}
      <a class="btn secondary" href="#fediverse">怎麼讀聯邦宇宙</a>
    </div>
    <ul class="nope" aria-label="xrend 沒有的東西">
      {#each NO_LIST.slice(0, 4) as item}
        <li><s>{item.label}</s></li>
      {/each}
    </ul>
  </div>
  <div class="hero-phone">
    <div class="blob" aria-hidden="true"></div>
    <Phone label="首頁" note="降溫過的貼文，會標示是誰改的">
      <Feed />
    </Phone>
  </div>
</section>

<!-- ─────────────── Answer first ─────────────── -->
<section class="container answer" id="what" aria-labelledby="what-title">
  <div class="answer-card">
    <h2 id="what-title">xrend 是什麼？</h2>
    <p class="definition">{DEFINITION}</p>
    <dl class="facts">
      <div><dt>平台</dt><dd>iOS</dd></div>
      <div><dt>讀得到</dt><dd>Mastodon · Misskey · matters.town</dd></div>
      <div><dt>分類</dt><dd>{categories.map((c) => c.emoji).join(' ')} 四種</dd></div>
      <div><dt>反應</dt><dd>{reactions.map((r) => r.emoji).join(' ')} 三種</dd></div>
      <div><dt>宵夜模式</dt><dd>{NUMBERS.nightStart}–{NUMBERS.nightEnd}</dd></div>
      <div><dt>水豚</dt><dd>預設 {NUMBERS.capybaraDefault} 分鐘</dd></div>
      <div><dt>字數上限</dt><dd>{NUMBERS.postMaxLength} 字</dd></div>
    </dl>
  </div>
</section>


<!-- ─────────────── Fediverse browser ─────────────── -->
<section class="container fedi" id="fediverse" aria-labelledby="fedi-title">
  <div class="fedi-grid">
    <div>
      <p class="eyebrow">ActivityPub · 聯邦宇宙</p>
      <h2 id="fedi-title">{FEDIVERSE.title}</h2>
      <p class="section-lead">{FEDIVERSE.lead}</p>
      <ol class="steps">
        {#each FEDIVERSE.steps as step, i}
          <li>
            <span class="step-n">{i + 1}</span>
            <div><strong>{step.title}</strong><p>{step.body}</p></div>
          </li>
        {/each}
      </ol>
    </div>
    <div class="fedi-phone">
      <Phone label="加一個來源" note="沒探測過就不給訂"><Sources /></Phone>
    </div>
  </div>

  <div class="kinds">
    {#each FEDIVERSE.kinds as kind}
      <article class="kind">
        <p class="eyebrow">{kind.name}</p>
        <code>{kind.example}</code>
        <p>{kind.what}</p>
      </article>
    {/each}
  </div>

  <h3 class="sub">實測過的站台軟體</h3>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th scope="col">軟體</th><th scope="col">訂標籤</th><th scope="col">訂帳號</th><th scope="col">備註</th></tr>
      </thead>
      <tbody>
        {#each FEDIVERSE.servers as row}
          <tr>
            <th scope="row">{row.software}</th>
            <td class:yes={row.tag === '可以'}>{row.tag}</td>
            <td class:yes={row.actor === '可以'}>{row.actor}</td>
            <td>{row.note}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="duo">
    <article class="panel">
      <p class="eyebrow">讀進來</p>
      <h3>別人的貼文，規則更嚴</h3>
      <ul>{#each FEDIVERSE.rules as rule}<li>{rule}</li>{/each}</ul>
    </article>
    <article class="panel">
      <p class="eyebrow">寫出去</p>
      <h3>連上你的 Mastodon</h3>
      <ul>{#each FEDIVERSE.write as line}<li>{line}</li>{/each}</ul>
    </article>
  </div>
  <p class="note limits">{FEDIVERSE.limits}</p>
</section>

<!-- ─────────────── Four rules ─────────────── -->
<section class="container rules" id="rules" aria-labelledby="rules-title">
  <header class="section-head">
    <p class="eyebrow">四條規則</p>
    <h2 id="rules-title">讓這裡不一樣的四件事</h2>
    <p class="section-lead">
      降溫、算了啦、宵夜模式在伺服器上執行，改過的 App 繞不過去；水豚住在你的手機上，但沒有關掉的開關。
    </p>
  </header>

  {#each RULES as rule, i}
    <article class="rule" class:flip={i % 2 === 1} id="rule-{rule.id}">
      <div class="rule-copy">
        <p class="eyebrow">{rule.kicker}</p>
        <h3>{rule.title}</h3>
        <p class="rule-lead">{rule.lead}</p>
        <ul>
          {#each rule.points as point}<li>{point}</li>{/each}
        </ul>
        {#if rule.id === 'soften'}
          <p class="proof">
            右邊畫面裡的每個字 —— 標出來的訊號、降溫後的句子 —— 都是建置這個網頁時，由 App
            用的同一個 <code>soften()</code> 實際算出來的。
          </p>
        {/if}
      </div>
      <div class="rule-phone">
        {#if rule.id === 'soften'}
          <Phone label="發文 · 即時降溫" note="預覽的句子，就是會存下來的句子">
            <Compose demo={softenDemo} category="cat_calories" />
          </Phone>
        {:else if rule.id === 'whatever'}
          <Phone label="發文 · 太熱" note="發布按鈕不存在">
            <Compose demo={hotDemo} category="soft_daily" />
          </Phone>
        {:else if rule.id === 'night'}
          <Phone label="宵夜模式" note="伺服器說了算" variant="night">
            <Night />
          </Phone>
        {:else}
          <Phone label="水豚" note="沒有「關掉」這個選項">
            <CapybaraLock />
          </Phone>
        {/if}
      </div>
    </article>
  {/each}
</section>

<!-- ─────────────── Full UI tour ─────────────── -->
<section class="tour" id="tour" aria-labelledby="tour-title">
  <div class="container">
    <header class="section-head">
      <p class="eyebrow">完整介面</p>
      <h2 id="tour-title">每一個畫面都是軟的</h2>
      <p class="section-lead">
        四種主題色、淺色和深色都是真的實作，不是深色硬撐。挑一個看看 —— 這個切換不用任何
        JavaScript。
      </p>
    </header>

    <fieldset class="switch">
      <legend class="sr-only">主題色</legend>
      {#each accents as accent, i}
        <input class="sr-only" type="radio" name="accent" id="accent-{accent.id}" checked={i === 0} />
        <label for="accent-{accent.id}"><i style:background={accent.hex}></i>{accent.label}</label>
      {/each}
    </fieldset>
    <fieldset class="switch">
      <legend class="sr-only">亮暗</legend>
      <input class="sr-only" type="radio" name="mode" id="mode-auto" checked />
      <label for="mode-auto">跟系統</label>
      <input class="sr-only" type="radio" name="mode" id="mode-light" />
      <label for="mode-light">淺色</label>
      <input class="sr-only" type="radio" name="mode" id="mode-dark" />
      <label for="mode-dark">深色</label>
    </fieldset>
  </div>

  <div class="rail" tabindex="-1">
    <Phone label="首頁" note="杯子切換、全部／話題"><Feed /></Phone>
    <Phone label="發文" note="即時降溫預覽"><Compose demo={softenDemo} category="cat_calories" /></Phone>
    <Phone label="杯子" note="甜度、冰量、加料"><Cups /></Phone>
    <Phone label="找找看" note="最軟的話題排最前面"><Search /></Phone>
    <Phone label="加一個來源" note="標籤或帳號，先探測再訂"><Sources /></Phone>
    <Phone label="設定" note="主題、水豚指數、登入方式"><Settings /></Phone>
    <Phone label="宵夜模式" note="只剩食物" variant="night"><Night /></Phone>
    <Phone label="暴力模式" note="只改變你讀到什麼" variant="violent"><Violent /></Phone>
    <Phone label="水豚" note="一分鐘，然後去喝水"><CapybaraLock /></Phone>
  </div>
  <p class="container meta rail-note">示意畫面。貼文內容為說明用，降溫結果由 <code>@repo/core</code> 實際計算。</p>
</section>

<!-- ─────────────── Cups ─────────────── -->
<section class="container cups" id="cups" aria-labelledby="cups-title">
  <div class="cups-grid">
    <div>
      <p class="eyebrow">杯子</p>
      <h2 id="cups-title">{CUP.title}</h2>
      <p class="section-lead">{CUP.lead}</p>
      <div class="recipe">
        {#each CUP.parts as part}
          <div class="recipe-row">
            <div class="recipe-name">
              <strong>{part.name}</strong>
              <span>{part.what}</span>
            </div>
            <div class="recipe-levels">
              {#each part.levels as level}<span>{level}</span>{/each}
            </div>
            <p>{part.note}</p>
          </div>
        {/each}
      </div>
      <ul class="checks">
        {#each CUP.local as point}<li>{point}</li>{/each}
      </ul>
    </div>
    <div class="cups-phone">
      <Phone label="杯子" note="配方只存在這支手機上"><Cups /></Phone>
    </div>
  </div>
</section>

<!-- ─────────────── Compare ─────────────── -->
<section class="container compare" id="compare" aria-labelledby="compare-title">
  <header class="section-head">
    <p class="eyebrow">差在哪</p>
    <h2 id="compare-title">跟一般社群 App 比起來</h2>
  </header>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th scope="col"></th><th scope="col">一般社群 App</th><th scope="col">xrend</th></tr>
      </thead>
      <tbody>
        {#each COMPARE as row}
          <tr><th scope="row">{row.aspect}</th><td>{row.typical}</td><td>{row.xrend}</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
  <ul class="nope-grid">
    {#each NO_LIST as item}
      <li><s>{item.label}</s><span>{item.why}</span></li>
    {/each}
  </ul>
</section>

<!-- ─────────────── Account ─────────────── -->
<section class="container account" aria-label="帳號">
  <article class="panel">
    <p class="eyebrow">帳號</p>
    <h2>不用 email，不用密碼</h2>
    <p>
      用 Passkey 或 Sign in with Apple 進來，名字是從隨機 id 推出來的 —— 我們也不知道你是誰。Passkey
      透過 iCloud 鑰匙圈同步，換手機直接進得去。
    </p>
    <ul>
      <li>沒有廣告、沒有第三方分析或追蹤 SDK。</li>
      <li>可以先用訪客模式看看，想發文時再登入。</li>
      <li>刪除帳號是真的刪：貼文、反應、登入方式一起。</li>
    </ul>
    <p><a href="/privacy">隱私政策是照程式碼實際做的事寫的 →</a></p>
  </article>
</section>

<!-- ─────────────── FAQ ─────────────── -->
<section class="container faq" id="faq" aria-labelledby="faq-title">
  <header class="section-head">
    <p class="eyebrow">常見問題</p>
    <h2 id="faq-title">大家會問的</h2>
  </header>
  <div class="faq-list">
    {#each FAQ as item, i}
      <details open={i === 0}>
        <summary><h3>{item.q}</h3><span class="plus" aria-hidden="true"></span></summary>
        <p>{item.a}</p>
      </details>
    {/each}
  </div>
</section>

<!-- ─────────────── Closing ─────────────── -->
<section class="container closing">
  <div class="closing-card">
    <h2>去喝杯水吧</h2>
    <p>
      xrend 目前只有 iOS 版。有問題或想說什麼，寫信到
      <a href="mailto:{SITE.email}">{SITE.email}</a>，人會看。
    </p>
    <div class="ctas">
      {#if SITE.appStoreUrl}<a class="btn" href={SITE.appStoreUrl}>在 App Store 下載</a>{/if}
      <a class="btn secondary" href="/support">支援與常見問題</a>
      <a class="btn secondary" href="/developers">給開發者與 AI</a>
    </div>
  </div>
</section>

<style>
  /* ---------- shared section scaffolding ---------- */
  section {
    margin-top: 7rem;
  }
  .section-head {
    max-width: 40rem;
    margin-bottom: 2.5rem;
  }
  .eyebrow {
    margin: 0 0 0.4rem;
    font: 600 0.82rem/1.4 var(--font-rounded);
    letter-spacing: 0.08em;
    color: var(--accent-strong);
  }
  h2 {
    font: 700 clamp(1.7rem, 3.4vw, 2.4rem) / 1.3 var(--font-rounded);
    margin: 0 0 0.75rem;
    letter-spacing: 0.01em;
    text-wrap: balance;
  }
  .section-lead {
    font-size: 1.08rem;
    color: var(--text-2);
    margin: 0;
    text-wrap: pretty;
  }

  /* ---------- hero ---------- */
  .hero {
    margin-top: 2.5rem;
    display: grid;
    gap: 3rem;
    align-items: center;
    grid-template-columns: 1fr;
  }
  @media (min-width: 1040px) {
    .hero {
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 4rem;
      margin-top: 4rem;
    }
  }
  .kicker {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0 0 1.2rem;
    padding: 0.3rem 0.9rem;
    border-radius: 9999px;
    background: var(--bg-2);
    border: 1px solid var(--border);
    font-size: 0.88rem;
    color: var(--text-2);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 9999px;
    background: var(--accent);
  }
  h1 {
    font: 800 clamp(2rem, 7.4vw, 3.5rem) / 1.25 var(--font-rounded);
    margin: 0;
    letter-spacing: 0.005em;
  }
  /* Each clause of the slogan stays whole; the break is between them. */
  h1 .line {
    display: block;
  }
  @media (min-width: 420px) {
    h1 .line {
      white-space: nowrap;
    }
  }
  .soft {
    color: var(--accent-strong);
    display: inline-block;
    animation: melt 5s ease-in-out infinite;
    transform-origin: 50% 100%;
  }
  @keyframes melt {
    0%,
    80%,
    100% {
      transform: none;
    }
    88% {
      transform: scale(1.04, 0.94);
    }
    94% {
      transform: scale(0.98, 1.02);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .soft {
      animation: none;
    }
  }
  .hero .lead {
    margin: 1.4rem 0 0;
    max-width: 34rem;
    font-size: 1.12rem;
    color: var(--text-2);
    text-wrap: pretty;
  }
  .ctas {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-top: 2rem;
  }
  .nope {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    list-style: none;
    padding: 0;
    margin: 2rem 0 0;
  }
  .nope li {
    margin: 0;
    padding: 0.2rem 0.85rem;
    border-radius: 9999px;
    border: 1px dashed var(--border);
    color: var(--text-3);
    font-size: 0.9rem;
  }
  .nope s {
    text-decoration-color: var(--accent);
    text-decoration-thickness: 2px;
  }
  .hero-phone {
    position: relative;
    display: flex;
    justify-content: center;
  }
  .blob {
    position: absolute;
    inset: 8% 4% 18%;
    border-radius: 45% 55% 50% 50% / 55% 45% 55% 45%;
    background: var(--accent-soft);
    filter: blur(2px);
    z-index: -1;
  }

  /* ---------- answer card ---------- */
  .answer {
    margin-top: 5rem;
  }
  .answer-card {
    border-radius: 32px;
    padding: clamp(1.4rem, 4vw, 2.6rem);
    background: var(--bg-2);
    border: 1px solid var(--border);
  }
  .answer-card h2 {
    font-size: 1.35rem;
  }
  .definition {
    font-size: 1.12rem;
    color: var(--text);
    margin: 0;
    max-width: 52rem;
  }
  .facts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
    gap: 0.75rem;
    margin: 1.75rem 0 0;
  }
  .facts div {
    padding: 0.85rem 1rem;
    border-radius: 20px;
    background: var(--bg-3);
  }
  .facts dt {
    font-size: 0.8rem;
    color: var(--text-3);
  }
  .facts dd {
    margin: 0;
    font: 600 1.05rem/1.4 var(--font-rounded);
    color: var(--text);
  }

  /* ---------- rules ---------- */
  .rule {
    display: grid;
    gap: 2.5rem;
    align-items: center;
    padding: 2.5rem 0;
    border-top: 1px solid var(--border);
  }
  @media (min-width: 900px) {
    .rule {
      grid-template-columns: 1fr auto;
      gap: 5rem;
    }
    .rule.flip .rule-copy {
      order: 2;
    }
  }
  .rule h3 {
    font: 700 clamp(1.4rem, 2.6vw, 1.9rem) / 1.3 var(--font-rounded);
    margin: 0 0 0.75rem;
  }
  .rule-lead {
    font-size: 1.08rem;
    color: var(--text);
  }
  .rule ul {
    padding: 0;
    list-style: none;
  }
  .rule li {
    position: relative;
    padding-left: 1.5rem;
  }
  .rule li::before {
    content: '';
    position: absolute;
    left: 0.2rem;
    top: 0.72em;
    width: 8px;
    height: 8px;
    border-radius: 9999px;
    background: var(--accent);
  }
  .proof {
    font-size: 0.92rem;
    padding: 0.9rem 1.1rem;
    border-radius: 20px;
    background: var(--bg-3);
  }
  .rule-phone {
    display: flex;
    justify-content: center;
  }

  /* ---------- tour ---------- */
  .tour {
    padding: 5rem 0 3rem;
    background: var(--bg-3);
    border-radius: 48px;
    margin-left: max(0px, calc((100vw - var(--max)) / 2 - 3rem));
    margin-right: max(0px, calc((100vw - var(--max)) / 2 - 3rem));
  }
  @media (max-width: 640px) {
    .tour {
      border-radius: 32px;
    }
  }
  .switch {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    border: 0;
    padding: 0;
    margin: 0 0 0.75rem;
  }
  .switch label {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
    padding: 0 1rem;
    border-radius: 9999px;
    background: var(--bg-2);
    border: 1px solid var(--border);
    color: var(--text-2);
    font: 600 0.95rem/1 var(--font-rounded);
    cursor: pointer;
    transition: background-color 160ms ease, box-shadow 160ms ease;
  }
  .switch label i {
    width: 16px;
    height: 16px;
    border-radius: 9999px;
  }
  .switch input:checked + label {
    color: var(--text);
    box-shadow: inset 0 0 0 2px var(--accent);
    background: var(--accent-soft);
  }
  .switch input:focus-visible + label {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }
  .rail {
    display: flex;
    gap: 2.2rem;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    /* Percentages here are of .tour's width, so the first phone lines up with
       the heading above it at any viewport. */
    padding: 2.5rem max(var(--gutter), calc((100% - var(--max)) / 2 + var(--gutter))) 1.5rem;
    scrollbar-width: thin;
    scrollbar-color: var(--accent) transparent;
  }
  .rail > :global(*) {
    scroll-snap-align: center;
  }
  .rail-note {
    margin: 0 auto;
  }

  /* ---------- cups ---------- */
  .cups-grid {
    display: grid;
    gap: 3rem;
    align-items: center;
  }
  @media (min-width: 900px) {
    .cups-grid {
      grid-template-columns: 1fr auto;
      gap: 5rem;
    }
  }
  .recipe {
    margin-top: 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .recipe-row {
    display: grid;
    gap: 0.5rem 1.2rem;
    grid-template-columns: 7rem 1fr;
    padding: 1.1rem 1.25rem;
    border-radius: 24px;
    background: var(--bg-2);
    border: 1px solid var(--border);
  }
  .recipe-row p {
    grid-column: 1 / -1;
    margin: 0;
    font-size: 0.92rem;
  }
  @media (max-width: 520px) {
    .recipe-row {
      grid-template-columns: 1fr;
    }
  }
  .recipe-name {
    display: flex;
    flex-direction: column;
  }
  .recipe-name strong {
    font: 700 1.15rem/1.3 var(--font-rounded);
  }
  .recipe-name span {
    font-size: 0.85rem;
    color: var(--text-3);
  }
  .recipe-levels {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    align-items: center;
  }
  .recipe-levels span {
    padding: 0.15rem 0.75rem;
    border-radius: 16px;
    background: var(--bg-3);
    font-size: 0.9rem;
    color: var(--text-2);
  }
  .checks {
    list-style: none;
    padding: 0;
    margin-top: 1.5rem;
  }
  .checks li {
    position: relative;
    padding-left: 1.8rem;
  }
  .checks li::before {
    content: '✓';
    position: absolute;
    left: 0.2rem;
    color: var(--accent-strong);
    font-weight: 700;
  }
  .cups-phone {
    display: flex;
    justify-content: center;
  }

  /* ---------- compare ---------- */
  .table-wrap {
    overflow-x: auto;
    border-radius: 28px;
    border: 1px solid var(--border);
    background: var(--bg-2);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    min-width: 34rem;
  }
  th,
  td {
    text-align: left;
    padding: 1rem 1.25rem;
    vertical-align: top;
    line-height: 1.6;
  }
  thead th {
    font: 600 0.85rem/1.4 var(--font-rounded);
    color: var(--text-3);
    border-bottom: 1px solid var(--border);
  }
  tbody tr + tr th,
  tbody tr + tr td {
    border-top: 1px solid var(--border);
  }
  tbody th {
    font-weight: 600;
    color: var(--text);
    white-space: nowrap;
  }
  td {
    color: var(--text-2);
  }
  .compare td:last-child {
    color: var(--text);
    background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
  }
  .nope-grid {
    list-style: none;
    padding: 0;
    margin: 1.5rem 0 0;
    display: grid;
    gap: 0.75rem;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  }
  .nope-grid li {
    margin: 0;
    padding: 1rem 1.2rem;
    border-radius: 24px;
    border: 1px dashed var(--border);
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .nope-grid s {
    font: 700 1.1rem/1.3 var(--font-rounded);
    color: var(--text);
    text-decoration-color: var(--accent);
    text-decoration-thickness: 3px;
  }
  .nope-grid span {
    font-size: 0.92rem;
  }

  /* ---------- duo ---------- */
  .duo {
    display: grid;
    gap: 1.25rem;
    grid-template-columns: repeat(auto-fit, minmax(20rem, 1fr));
  }
  @media (max-width: 400px) {
    .duo {
      grid-template-columns: 1fr;
    }
  }
  .panel {
    padding: clamp(1.4rem, 4vw, 2.2rem);
    border-radius: 32px;
    background: var(--bg-2);
    border: 1px solid var(--border);
  }
  .panel h2 {
    font-size: clamp(1.4rem, 2.6vw, 1.8rem);
  }

  /* ---------- fediverse ---------- */
  .fedi-grid {
    display: grid;
    gap: 3rem;
    align-items: center;
  }
  @media (min-width: 900px) {
    .fedi-grid {
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 5rem;
    }
  }
  .fedi-phone {
    display: flex;
    justify-content: center;
  }
  .steps {
    list-style: none;
    padding: 0;
    margin: 2rem 0 0;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .steps li {
    display: flex;
    gap: 1rem;
    margin: 0;
    padding: 1rem 1.2rem;
    border-radius: 24px;
    background: var(--bg-2);
    border: 1px solid var(--border);
  }
  .steps strong {
    font: 700 1.08rem/1.4 var(--font-rounded);
  }
  .steps p {
    margin: 0.2rem 0 0;
    font-size: 0.95rem;
  }
  .step-n {
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 9999px;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    font: 700 0.95rem/1 var(--font-rounded);
  }
  .kinds {
    display: grid;
    gap: 1rem;
    grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
    margin: 3rem 0;
  }
  .kind {
    padding: 1.4rem 1.5rem;
    border-radius: 28px;
    background: var(--accent-soft);
  }
  .kind code {
    background: var(--bg-2);
    font-size: 0.95rem;
  }
  .kind p:last-child {
    margin: 0.6rem 0 0;
    color: var(--text);
  }
  .sub {
    font: 700 1.2rem/1.4 var(--font-rounded);
    margin: 0 0 1rem;
  }
  td.yes {
    color: var(--text);
    font-weight: 600;
  }
  .fedi .duo {
    margin-top: 1.25rem;
  }
  .panel h3 {
    font: 700 1.3rem/1.4 var(--font-rounded);
    margin: 0 0 0.5rem;
  }
  .limits {
    margin-top: 2rem;
    font-size: 0.95rem;
  }
  .account .panel {
    max-width: 48rem;
  }

  /* ---------- faq ---------- */
  .faq-list {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  details {
    border-radius: 24px;
    background: var(--bg-2);
    border: 1px solid var(--border);
    padding: 0 1.3rem;
  }
  summary {
    list-style: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 1rem;
    min-height: 60px;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary h3 {
    flex: 1;
    margin: 0;
    font: 600 1.05rem/1.5 var(--font-rounded);
  }
  .plus {
    position: relative;
    width: 28px;
    height: 28px;
    flex: none;
    border-radius: 9999px;
    background: var(--bg-3);
  }
  .plus::before,
  .plus::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: 12px;
    height: 2px;
    border-radius: 2px;
    background: var(--text-2);
    transform: translate(-50%, -50%);
    transition: transform 200ms ease;
  }
  .plus::after {
    transform: translate(-50%, -50%) rotate(90deg);
  }
  details[open] .plus::after {
    transform: translate(-50%, -50%) rotate(0deg);
  }
  details p {
    margin: 0 0 1.2rem;
  }

  /* ---------- closing ---------- */
  .closing-card {
    text-align: center;
    padding: clamp(2rem, 6vw, 4rem) clamp(1.2rem, 4vw, 3rem);
    border-radius: 40px;
    background: var(--accent-soft);
  }
  .closing-card p {
    max-width: 32rem;
    margin: 0 auto;
    color: var(--text);
  }
  .closing-card .ctas {
    justify-content: center;
  }
</style>
