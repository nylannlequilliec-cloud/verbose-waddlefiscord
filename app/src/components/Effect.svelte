<script lang="ts">
  // Effet de profil : par-dessus toute la carte. 12 particules max, transform/opacity uniquement.
  import CodeSandbox from './CodeSandbox.svelte'
  let { kind, code = '' }: { kind: string; code?: string } = $props()
  // Positions « au hasard » mais fixes (pas de saut à chaque affichage).
  const P = Array.from({ length: 12 }, (_, i) => ({ i, x: (i * 37 + 11) % 96, y: (i * 53 + 7) % 90, d: ((i * 0.61) % 4).toFixed(2), s: 0.6 + ((i * 7) % 5) / 8 }))
  const CONF = ['#ff6b4a', '#ffd36b', '#6fd3c1', '#f59bbd', '#8cc0ff', '#b5e07a']
</script>

<div class="fx {kind}" aria-hidden="true">
  {#if kind === 'spark' || kind === 'embers'}{#each P as p (p.i)}<i class="up" style="left:{p.x}%;animation-delay:-{p.d}s;--k:{p.s}"></i>{/each}
  {:else if kind === 'aurora'}<i class="ab" style="left:-30%;top:30%"></i><i class="ab b2" style="right:-35%;top:55%"></i>
  {:else if kind === 'snow'}{#each P as p (p.i)}<i class="sn" style="left:{p.x}%;animation-delay:-{p.d}s;--k:{p.s}"></i>{/each}
  {:else if kind === 'confetti'}{#each P as p (p.i)}<i class="cf" style="left:{p.x}%;animation-delay:-{p.d}s;background:{CONF[p.i % CONF.length]}"></i>{/each}
  {:else if kind === 'bubbles'}{#each P.slice(0, 9) as p (p.i)}<i class="bb" style="left:{p.x}%;animation-delay:-{p.d}s;--k:{p.s}"></i>{/each}
  {:else if kind === 'twinkle'}{#each P as p (p.i)}<i class="tw" style="left:{p.x}%;top:{p.y}%;animation-delay:-{p.d}s"></i>{/each}
  {:else if kind === 'hearts'}{#each P.slice(0, 8) as p (p.i)}<i class="ht" style="left:{p.x}%;animation-delay:-{p.d}s;--k:{p.s}">♥</i>{/each}
  {:else if kind === 'custom' && code}<CodeSandbox {code} title="Effet de profil" />
  {/if}
</div>

<style>
  .fx{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:3;border-radius:inherit}
  .fx i{position:absolute;display:block;font-style:normal;will-change:transform,opacity}
  .up{bottom:-8px;width:6px;height:6px;border-radius:50%;background:var(--pa,var(--accent));box-shadow:0 0 8px var(--pa,var(--accent));animation:fxup 4s ease-in infinite}
  .embers .up{background:#ffb36b;box-shadow:0 0 8px #ff7a3d;width:4px;height:4px;animation-duration:3.2s}
  .ab{width:90%;height:60%;border-radius:50%;background:radial-gradient(closest-side,color-mix(in srgb,var(--pa,var(--accent)) 55%,transparent),transparent);opacity:.55;animation:fxdrift 8s ease-in-out infinite}
  .b2{background:radial-gradient(closest-side,#38e1ff88,transparent);animation-delay:-4s}
  .sn{top:-10px;width:6px;height:6px;border-radius:50%;background:#fff;opacity:.85;animation:fxfall 6s linear infinite}
  .cf{top:-10px;width:6px;height:10px;border-radius:2px;animation:fxconf 4.5s linear infinite}
  .bb{bottom:-24px;width:18px;height:18px;border-radius:50%;border:1.5px solid #ffffffaa;background:radial-gradient(circle at 30% 30%,#ffffff55,transparent 60%);animation:fxup 6s ease-in infinite}
  .tw{width:4px;height:4px;border-radius:50%;background:#fff;box-shadow:0 0 6px #fff;animation:fxtw 2.6s ease-in-out infinite}
  .ht{bottom:-20px;color:#ff6fa8;font-size:16px;animation:fxup 5s ease-in infinite}
  @keyframes fxup{0%{transform:translateY(0) scale(calc(var(--k,1)*.6));opacity:0}15%{opacity:1}100%{transform:translate(12px,-460px) scale(var(--k,1));opacity:0}}
  @keyframes fxfall{0%{transform:translate(0,0) scale(var(--k,1))}50%{transform:translate(14px,240px) scale(var(--k,1))}100%{transform:translate(-6px,480px) scale(var(--k,1))}}
  @keyframes fxconf{0%{transform:translateY(0) rotate(0)}100%{transform:translateY(480px) rotate(720deg)}}
  @keyframes fxtw{0%,100%{transform:scale(.3);opacity:.1}50%{transform:scale(1.2);opacity:1}}
  @keyframes fxdrift{0%,100%{transform:translate(0,0)}50%{transform:translate(70px,-40px)}}
  :global(:root.idle) .fx i{animation-play-state:paused}
  :global(.calm) .fx i{animation:none;opacity:0}
</style>
