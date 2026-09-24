<script lang="ts">
  /**
   * The floating tab bar: a 56-tall pill (max 343 wide) holding four tabs, and
   * a separate round compose button 20pt to its right. Same icons as
   * app/(tabs)/_layout.tsx — cloud, search, cafe, options.
   */
  import Icon from './Icon.svelte';

  let { current = 'feed' }: { current?: 'feed' | 'search' | 'cups' | 'settings' } = $props();

  const tabs = [
    { id: 'feed', icon: 'cloud', label: '首頁' },
    { id: 'search', icon: 'search', label: '找找看' },
    { id: 'cups', icon: 'cafe', label: '杯子' },
    { id: 'settings', icon: 'options', label: '設定' },
  ] as const;
</script>

<div class="bar">
  <nav class="pill" aria-label="分頁">
    {#each tabs as tab}
      <span class="tab" class:on={tab.id === current} title={tab.label}>
        <Icon name={tab.icon} size={22} filled={tab.id === current} />
      </span>
    {/each}
  </nav>
  <span class="fab" title="發文"><Icon name="add" size={24} /></span>
</div>

<style>
  .bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 34px;
    display: flex;
    justify-content: center;
    gap: 20px;
    padding: 0 20px;
    z-index: 5;
  }
  .pill {
    flex: 1;
    max-width: 260px;
    height: 56px;
    border-radius: 9999px;
    background: var(--bg2);
    border: 1px solid var(--hair);
    box-shadow: 0 10px 22px -8px var(--shadow);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 24px;
  }
  .tab {
    color: var(--text3);
  }
  .tab.on {
    color: var(--accent-strong);
  }
  .fab {
    width: 56px;
    height: 56px;
    flex: none;
    border-radius: 9999px;
    background: var(--accent);
    color: var(--on-accent);
    display: grid;
    place-items: center;
    box-shadow: 0 10px 22px -8px var(--shadow);
  }
</style>
