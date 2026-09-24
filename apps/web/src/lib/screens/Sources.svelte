<script lang="ts">
  /**
   * source/add: the probe-before-subscribe form, filled with the app's own
   * placeholder values (klog.tw, 貓). Shown before the probe runs, because the
   * probe's answer is whatever that server says on the day — a mockup has no
   * business drawing a result.
   */
  import { categories } from '$lib/content';
  import Icon from '$lib/ui/Icon.svelte';
</script>

<div class="m-body">
  <header class="m-modal-head">
    <span class="m-round"><Icon name="close" size={20} /></span>
    <span class="m-title">加一個來源</span>
    <span class="m-round ghost"></span>
  </header>

  <div class="m-seg"><span class="on">一個標籤</span><span>一個帳號</span></div>

  <span class="m-label">站台網域</span>
  <div class="field">klog.tw</div>
  <span class="m-label">標籤</span>
  <div class="field"># 貓</div>

  <span class="m-label">要分到哪一類</span>
  <p class="m-caption help">你來決定，系統不會自己猜。</p>
  <div class="cats">
    {#each categories as c}
      <span class="m-chip" class:on={c.id === 'cat_calories'}>{c.emoji} {c.label}</span>
    {/each}
  </div>

  <div class="m-sunken note">
    <span class="m-caption">從聯邦宇宙拉進來的，一樣會先降溫，太吵的不收。</span>
  </div>

  <div class="actions">
    <span class="m-btn lg">先看看讀不讀得到</span>
    <span class="dir">瀏覽站台目錄 <Icon name="chevron" size={16} /></span>
  </div>
</div>

<style>
  .field {
    display: flex;
    align-items: center;
    min-height: 48px;
    margin-top: 8px;
    padding: 0 16px;
    border-radius: 16px;
    background: var(--bg3);
    color: var(--text1);
    font-size: 16px;
  }
  .help {
    margin: 4px 4px 8px;
  }
  .cats {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .note {
    margin-top: 18px;
  }
  .actions {
    position: absolute;
    left: 20px;
    right: 20px;
    bottom: 36px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
  }
  .actions .m-btn {
    align-self: stretch;
  }
  .dir {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font: 600 15px/1 var(--font-rounded);
    color: var(--accent-strong);
  }
</style>
