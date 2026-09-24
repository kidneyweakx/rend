<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * A phone-shaped frame around a screen drawn at the app's own point size
   * (375 × 780), then zoomed to fit. Drawing at 1:1 is what lets the mockups
   * use the app's tokens verbatim — card padding 18, radius 24, body 17 —
   * instead of a second, shrunken design system that would drift.
   *
   * `variant` pins a palette the theme switcher must not touch: 宵夜 is shown
   * dark because that is when it happens, 暴力模式 is red because that is the
   * point of it.
   */
  let {
    label,
    note,
    variant,
    children,
  }: {
    label: string;
    note?: string;
    variant?: 'night' | 'violent';
    children: Snippet;
  } = $props();
</script>

<figure class="device">
  <div class="phone {variant ?? ''}" role="img" aria-label="{label}（示意畫面）">
    <div class="screen">
      <div class="status" aria-hidden="true">
        <span>9:41</span>
        <span class="island"></span>
        <span class="bars"><i></i><i></i><i></i><b></b></span>
      </div>
      {@render children()}
    </div>
  </div>
  <figcaption>
    <strong>{label}</strong>
    {#if note}<span>{note}</span>{/if}
  </figcaption>
</figure>

<style>
  .device {
    margin: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    flex: none;
  }
  .phone {
    --zoom: 0.8;
    width: calc(375px * var(--zoom) + 20px);
    padding: 10px;
    border-radius: 54px;
    background: var(--device);
    box-shadow:
      0 1px 0 rgba(255, 255, 255, 0.08) inset,
      0 30px 60px -28px var(--shadow),
      0 12px 24px -16px var(--shadow);
  }
  .screen {
    position: relative;
    width: 375px;
    height: 780px;
    zoom: var(--zoom);
    border-radius: 55px;
    overflow: hidden;
    background: var(--bg1);
    color: var(--text1);
    font-family: var(--font-text);
    font-size: 17px;
    line-height: 1.45;
    letter-spacing: 0;
    isolation: isolate;
  }
  .status {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 54px;
    padding: 0 32px 0 44px;
    font: 600 16px/1 var(--font-rounded);
    color: var(--text1);
  }
  .island {
    width: 120px;
    height: 34px;
    border-radius: 20px;
    background: #000;
    margin-top: -4px;
  }
  .bars {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    width: 44px;
  }
  .bars i {
    width: 3px;
    background: var(--text1);
    border-radius: 1px;
  }
  .bars i:nth-child(1) {
    height: 5px;
  }
  .bars i:nth-child(2) {
    height: 8px;
  }
  .bars i:nth-child(3) {
    height: 11px;
  }
  .bars b {
    margin-left: 6px;
    width: 22px;
    height: 11px;
    border-radius: 3px;
    border: 1.5px solid var(--text1);
    box-shadow: inset -6px 0 0 -1px var(--bg1);
    background: var(--text1);
  }
  figcaption {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.15rem;
    text-align: center;
    max-width: 18rem;
    font-size: 0.95rem;
    line-height: 1.5;
  }
  figcaption strong {
    font-family: var(--font-rounded);
    color: var(--text);
  }
  figcaption span {
    color: var(--text-2);
    font-size: 0.88rem;
  }

  @media (max-width: 380px) {
    .phone {
      --zoom: 0.74;
      border-radius: 50px;
    }
  }
</style>
