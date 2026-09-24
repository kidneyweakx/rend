<script lang="ts">
  /**
   * apps/mobile/components/feed/PostCard.tsx as static markup: category chip
   * first, the softened / 沒降溫 chips beside it, body, optional original, the
   * author row under a hairline, then the three reaction pills.
   *
   * `damping` is `visualDamping()` from @repo/core, the same number the app
   * uses to fade and shrink a post that is still spiky after cooling.
   */
  import { reactions, CATEGORY_LABEL } from '$lib/content';
  import { CATEGORY_EMOJI, visualDamping, type PostCategory } from '@repo/core';
  import Icon from './Icon.svelte';

  let {
    category,
    text,
    handle,
    time,
    softenedBy = 'none',
    raw = false,
    heat = 0,
    original,
    topics = [],
    remote,
    active,
  }: {
    category: PostCategory;
    text: string;
    handle: string;
    time: string;
    softenedBy?: 'none' | 'rules' | 'gemini-flash';
    raw?: boolean;
    heat?: number;
    original?: string;
    topics?: string[];
    remote?: string;
    active?: 'sip' | 'melt' | 'drift';
  } = $props();

  const damping = $derived(visualDamping(heat));
  const engine = { rules: '規則降溫', 'gemini-flash': 'AI 降溫', none: '' } as const;
</script>

<article class="card">
  <div class="chips">
    <span class="chip">{CATEGORY_EMOJI[category]} {CATEGORY_LABEL[category]}</span>
    {#if raw}<span class="chip error">沒降溫</span>{/if}
    {#if softenedBy !== 'none'}<span class="chip soft">已降溫 · {engine[softenedBy]}</span>{/if}
  </div>

  <p class="body" style:opacity={damping.opacity} style:font-size="{17 * damping.fontScale}px">
    {text}
  </p>

  {#if original}
    <div class="original">
      <span class="caption">原文</span>
      <span class="orig-text">{original}</span>
    </div>
  {/if}

  {#if topics.length}
    <div class="topics">
      {#each topics as topic}<span class="topic">#{topic}</span>{/each}
    </div>
  {/if}

  {#if remote}
    <div class="remote">來自 {remote} · <u>看原始貼文</u></div>
  {/if}

  <div class="author">
    <span class="handle">{handle}</span>
    <span class="caption">{time}</span>
    <span class="menu"><Icon name="more" size={20} /></span>
  </div>

  <div class="reactions">
    {#each reactions as reaction}
      <span class="pill" class:on={active === reaction.id}>
        <span class="emoji">{reaction.emoji}</span>
        <span class="caption">{reaction.label}</span>
      </span>
    {/each}
  </div>
</article>

<style>
  .card {
    background: var(--bg2);
    border: 1px solid var(--hair);
    border-radius: 24px;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .chip {
    padding: 4px 8px;
    border-radius: 16px;
    background: var(--bg3);
    color: var(--text2);
    font-size: 11px;
    font-weight: 500;
  }
  .chip.soft {
    background: var(--accent-soft);
  }
  .chip.error {
    color: var(--error);
  }
  .body {
    margin: 0;
    color: var(--text1);
    line-height: 1.5;
  }
  .original {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-left: 12px;
    border-left: 3px solid var(--hair);
  }
  .orig-text {
    color: var(--text3);
    font-size: 13px;
  }
  .caption {
    color: var(--text3);
    font-size: 11px;
    font-weight: 500;
  }
  .topics {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .topic {
    font-size: 13px;
    color: var(--accent-strong);
    font-weight: 600;
  }
  .remote {
    font-size: 12px;
    color: var(--text3);
  }
  .author {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-top: 12px;
    border-top: 1px solid var(--hair);
  }
  .handle {
    flex: 1;
    font: 600 15px/1.3 var(--font-rounded);
    color: var(--text2);
  }
  .menu {
    color: var(--text3);
  }
  .reactions {
    display: flex;
    gap: 8px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 44px;
    padding: 0 12px;
    border-radius: 9999px;
    border: 1px solid var(--hair);
  }
  .pill.on {
    background: var(--accent-soft);
    border-color: transparent;
  }
  .pill.on .caption {
    color: var(--text1);
  }
  .emoji {
    font-size: 16px;
  }
</style>
