<script lang="ts">
  /**
   * The handful of glyphs the mockups need, drawn as strokes in the spirit of
   * the Ionicons outline set the app uses. Inline SVG so the page still ships
   * zero JavaScript and no icon font.
   */
  type Name =
    | 'cloud'
    | 'search'
    | 'cafe'
    | 'options'
    | 'add'
    | 'close'
    | 'moon'
    | 'more'
    | 'chevron'
    | 'arrow';

  let { name, size = 22, filled = false }: { name: Name; size?: number; filled?: boolean } =
    $props();
</script>

<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.8"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if name === 'cloud'}
    <path
      d="M7 18.5h10a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7.2 9.1 4.7 4.7 0 0 0 7 18.5Z"
      fill={filled ? 'currentColor' : 'none'}
    />
  {:else if name === 'search'}
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m15.5 15.5 4.5 4.5" />
  {:else if name === 'cafe'}
    <path
      d="M5 8h11v6.5A4.5 4.5 0 0 1 11.5 19h-2A4.5 4.5 0 0 1 5 14.5V8Z"
      fill={filled ? 'currentColor' : 'none'}
    />
    <path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16" />
    <path d="M8 3.5c0 1 1 1.3 1 2.3M11.5 3.5c0 1 1 1.3 1 2.3" />
  {:else if name === 'options'}
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" fill={filled ? 'currentColor' : 'none'} />
    <circle cx="9" cy="17" r="2" fill={filled ? 'currentColor' : 'none'} />
  {:else if name === 'add'}
    <path d="M12 5v14M5 12h14" stroke-width="2.2" />
  {:else if name === 'close'}
    <path d="M6 6l12 12M18 6 6 18" />
  {:else if name === 'moon'}
    <path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z" />
  {:else if name === 'more'}
    <circle cx="6" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="18" cy="12" r="1.2" fill="currentColor" stroke="none" />
  {:else if name === 'chevron'}
    <path d="m9 6 6 6-6 6" />
  {:else if name === 'arrow'}
    <path d="M5 12h14M13 6l6 6-6 6" />
  {/if}
</svg>

<style>
  .icon {
    flex: none;
    display: block;
  }
</style>
