<script lang="ts">
  import { ini, col } from '../lib/util'
  let { name, seed = name, size = 34, font = 12, ring = 'var(--surface)', border = 2, dot = '', style = '' }:
    { name: string; seed?: string; size?: number; font?: number; ring?: string; border?: number; dot?: string; style?: string } = $props()
</script>

<span aria-hidden="true" style="position:relative;width:{size}px;height:{size}px;flex-shrink:0;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:{font}px;background:{col(seed)};color:#0d0e12;border:{border}px solid {ring};{style}">
  {ini(name)}
  {#if dot}<span style="position:absolute;right:-2px;bottom:-2px;width:{Math.max(10, size / 3.4)}px;height:{Math.max(10, size / 3.4)}px;border-radius:50%;border:2px solid var(--surface);background:{dot};transition:background .3s"></span>{/if}
</span>
