<script lang="ts">
  /**
   * apps/mobile/components/feed/Capybara.tsx, redrawn with the same boxes.
   *
   * Every rectangle below is that file's StyleSheet entry — same left/top,
   * same size, same radius — so the website's capybara is the app's capybara
   * rather than an illustration of it. Coat in text-secondary, cut-outs in the
   * background, the onsen and the yuzu in the accent. The breathing and
   * blinking are CSS keyframes (and stop under reduced motion).
   */
  let { width = 240 }: { width?: number } = $props();
</script>

<div class="frame" style:width="{width}px" style:height="{(width / 240) * 168}px" aria-hidden="true">
  <div class="art" style:transform="scale({width / 240})">
    <div class="b water-back"></div>
    <div class="animal">
      <div class="b coat ear"></div>
      <div class="b coat body"></div>
      <div class="b coat head"></div>
      <div class="b coat muzzle"></div>
      <div class="b cut eye"></div>
      <div class="b cut nostril"></div>
      <div class="b coat yuzu-stem"></div>
      <div class="b yuzu"></div>
    </div>
    <div class="b water-front"></div>
    <div class="b ripple far"></div>
    <div class="b ripple near"></div>
  </div>
</div>

<style>
  .frame {
    position: relative;
    overflow: visible;
  }
  .art {
    position: absolute;
    left: 0;
    top: 0;
    width: 240px;
    height: 168px;
    transform-origin: 0 0;
  }
  .b {
    position: absolute;
  }
  .animal {
    position: absolute;
    inset: 0;
    animation: bob 3.4s ease-in-out infinite alternate;
    transform-origin: 50% 70%;
  }
  .coat {
    background: var(--text2);
  }
  .cut {
    background: var(--bg1);
  }
  .water-back,
  .water-front {
    left: 0;
    right: 0;
    top: 108px;
    bottom: 0;
    background: var(--accent);
    border-radius: 32px 32px 0 0;
  }
  .water-back {
    opacity: 0.18;
  }
  .water-front {
    opacity: 0.25;
  }
  .ripple {
    border: 2px solid var(--accent);
    border-radius: 9999px;
    animation: ripple 3.4s ease-out infinite;
  }
  .ripple.near {
    left: 42px;
    top: 116px;
    width: 140px;
    height: 24px;
  }
  .ripple.far {
    left: 14px;
    top: 110px;
    width: 196px;
    height: 36px;
    animation-delay: -1.7s;
  }
  .body {
    left: 26px;
    top: 52px;
    width: 146px;
    height: 90px;
    border-radius: 45px;
  }
  .head {
    left: 138px;
    top: 40px;
    width: 88px;
    height: 72px;
    border-radius: 28px;
  }
  .muzzle {
    left: 196px;
    top: 64px;
    width: 36px;
    height: 48px;
    border-radius: 18px;
  }
  .ear {
    left: 148px;
    top: 26px;
    width: 22px;
    height: 18px;
    border-radius: 11px;
  }
  .eye {
    left: 180px;
    top: 60px;
    width: 10px;
    height: 10px;
    border-radius: 5px;
    animation: blink 2.8s infinite;
  }
  .nostril {
    left: 217px;
    top: 78px;
    width: 8px;
    height: 5px;
    border-radius: 3px;
  }
  .yuzu {
    left: 174px;
    top: 16px;
    width: 24px;
    height: 24px;
    border-radius: 9999px;
    background: var(--accent);
  }
  .yuzu-stem {
    left: 184px;
    top: 8px;
    width: 5px;
    height: 9px;
    border-radius: 3px;
  }

  @keyframes bob {
    from {
      transform: translateY(0) scale(1);
    }
    to {
      transform: translateY(4px) scale(1.035);
    }
  }
  @keyframes blink {
    0%,
    93%,
    100% {
      transform: scaleY(1);
    }
    95% {
      transform: scaleY(0.08);
    }
  }
  @keyframes ripple {
    from {
      opacity: 0.55;
      transform: scale(0.8);
    }
    to {
      opacity: 0;
      transform: scale(1.25);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .animal,
    .eye,
    .ripple {
      animation: none;
    }
  }
</style>
