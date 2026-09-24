<script lang="ts">
  /**
   * The compose modal for one real draft. `demo` is computed at build time by
   * `soften()` / `analyzeHeat()` in content.ts — the highlighted words are the
   * signals' own `match` substrings, not a guess at which ones look bad.
   */
  import { NUMBERS, type softenDemo } from '$lib/content';
  import { categories } from '$lib/content';
  import Icon from '$lib/ui/Icon.svelte';

  let { demo, category }: { demo: typeof softenDemo; category: string } = $props();

  const hot = $derived(demo.level === 'hot');
  const levelLabel = { calm: '很平靜', warm: '有點熱', hot: '太容易吵起來了' } as const;

  /** Split the draft around every signal match so each one can be marked. */
  const pieces = $derived.by(() => {
    const matches = [...new Set(demo.signals.map((s) => s.match))].filter(Boolean);
    if (matches.length === 0) return [{ text: demo.input, mark: false }];
    const escaped = matches.map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(${escaped.join('|')})`, 'g');
    return demo.input
      .split(re)
      .filter(Boolean)
      .map((text) => ({ text, mark: matches.includes(text) }));
  });

  const remaining = $derived(NUMBERS.postMaxLength - [...demo.input].length);
  const shownSignals = $derived([...new Map(demo.signals.map((s) => [s.match, s])).values()]);
</script>

<div class="m-body compose">
  <header class="m-modal-head">
    <span class="m-round"><Icon name="close" size={20} /></span>
    <span class="m-title">說點什麼</span>
    <span class="m-round ghost"></span>
  </header>

  <p class="draft">
    {#each pieces as piece}{#if piece.mark}<mark class:hot>{piece.text}</mark>{:else}{piece.text}{/if}{/each}<span class="caret"></span>
  </p>
  <div class="count">還可以打 {remaining} 字</div>

  <div class="meter">
    <span class="m-caption">{levelLabel[demo.level]}</span>
    <div class="track"><i class={demo.level} style:width="{Math.min(100, demo.score * 100)}%"></i></div>
    <div class="signals">
      {#each shownSignals as signal}
        <span class="m-chip"><b>{signal.label}</b> {signal.match}</span>
      {/each}
    </div>
  </div>

  {#if hot}
    <div class="m-sunken">
      <span class="m-caption">這篇大概會吵起來，按「算了啦」比較好</span>
    </div>
  {:else}
    <div class="m-sunken">
      <span class="m-caption strong">幫你降溫了 · {demo.engine === 'rules' ? '規則降溫' : 'AI 降溫'}</span>
      <p class="cooled">{demo.output}</p>
      <span class="m-caption">你原本寫的：{demo.input}</span>
    </div>
  {/if}

  <div class="m-caption label">這是什麼</div>
  <div class="cats">
    {#each categories as c}
      <span class="m-chip" class:on={c.id === category}>{c.emoji} {c.label}</span>
    {/each}
  </div>

  <div class="actions">
    {#if hot}
      <span class="m-btn lg whatever">算了啦</span>
    {:else}
      <span class="m-btn lg">發布</span>
    {/if}
  </div>
</div>

<style>
  .compose {
    padding-top: 4px;
  }
  .draft {
    margin: 8px 0 0;
    font-size: 19px;
    line-height: 1.6;
    color: var(--text1);
    min-height: 92px;
  }
  mark {
    background: color-mix(in srgb, var(--warning) 30%, transparent);
    color: inherit;
    border-radius: 6px;
    padding: 0 2px;
  }
  mark.hot {
    background: color-mix(in srgb, var(--error) 30%, transparent);
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1.1em;
    vertical-align: -0.15em;
    margin-left: 1px;
    background: var(--accent);
    animation: caret 1.1s steps(1) infinite;
  }
  @keyframes caret {
    50% {
      opacity: 0;
    }
  }
  .count {
    text-align: right;
    font-size: 12px;
    color: var(--text3);
  }
  .meter {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 14px 0;
  }
  .track {
    height: 6px;
    border-radius: 9999px;
    background: var(--bg3);
    overflow: hidden;
  }
  .track i {
    display: block;
    height: 100%;
    border-radius: 9999px;
    background: var(--success);
  }
  .track i.warm {
    background: var(--warning);
  }
  .track i.hot {
    background: var(--error);
  }
  .signals {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .signals b {
    font-weight: 500;
    color: var(--text2);
  }
  .cooled {
    margin: 6px 0;
    font-size: 16px;
    color: var(--text1);
  }
  .strong {
    color: var(--text2);
  }
  .label {
    margin: 18px 0 8px;
  }
  .cats {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .actions {
    position: absolute;
    left: 20px;
    right: 20px;
    bottom: 40px;
  }
  @media (prefers-reduced-motion: reduce) {
    .caret {
      animation: none;
    }
  }
</style>
