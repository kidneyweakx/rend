<script lang="ts">
  /**
   * The mark from apps/mobile/assets/logo.svg — stem and bowl in the text
   * colour, the leg in the accent, exactly as icon.svg splits it.
   */
  let { size = 28 }: { size?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 1024 1024"
  fill="none"
  stroke-width="124"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <g transform="translate(-13 -18)">
    <path d="M350,280 L570,280 A130,130 0 0 1 570,540 L350,540" stroke="currentColor" />
    <path d="M350,280 L350,780" stroke="currentColor" />
    <path d="M452,540 L700,780" stroke="var(--accent)" />
  </g>
</svg>
