<script lang="ts">
  // Décoration autour d'un avatar. Intégrées : CSS pur, animées en transform/opacity (pas de repeinture).
  // « custom » : le code de la personne, dans une iframe bac à sable (130 % de l'avatar).
  import CodeSandbox from './CodeSandbox.svelte'
  let { kind, size, code = '' }: { kind: string; size: number; code?: string } = $props()
  const FL = [0, 1, 2, 3, 4, 5, 6, 7]
</script>

<span class="dk k-{kind}" aria-hidden="true" style="--s:{size}px">
  {#if kind === 'neon'}<i class="ring"></i>
  {:else if kind === 'orbit'}<i class="orb"></i>
  {:else if kind === 'halo'}<i class="hal"></i><i class="hal" style="animation-delay:-1s"></i>
  {:else if kind === 'flames'}{#each FL as i (i)}<i class="fl" style="--r:{i * 45 - 157}deg;animation-delay:{-(i * 0.17)}s"></i>{/each}
  {:else if kind === 'stars'}{#each [[-4, 8, 0], [88, 0, 0.6], [92, 78, 1.1], [0, 84, 1.6]] as [x, y, d] (x)}<i class="st" style="left:{x}%;top:{y}%;animation-delay:{d}s">✦</i>{/each}
  {:else if kind === 'aurora'}<i class="au"></i>
  {:else if kind === 'frost'}<i class="fr"></i><i class="fl2" style="left:78%;top:-6%">❄</i><i class="fl2" style="left:-8%;top:62%;animation-delay:-1.4s">❄</i>
  {:else if kind === 'ears'}<i class="ear l"></i><i class="ear r"></i>
  {:else if kind === 'custom' && code}<span class="cz"><CodeSandbox {code} title="Décoration d'avatar" /></span>
  {/if}
</span>

<style>
  .dk{position:absolute;inset:0;pointer-events:none;z-index:2}
  .dk i{position:absolute;display:block;font-style:normal;will-change:transform}
  /* derrière le visage */
  .k-neon,.k-halo,.k-flames,.k-aurora,.k-ears{z-index:0}
  .ring{inset:calc(var(--s)*-.08);border-radius:50%;background:conic-gradient(var(--accent),#ffd36b,#3fbf7f,#38e1ff,#3fbf7f,#ffd36b,var(--accent));animation:dspin 2.6s linear infinite}
  .orb{inset:calc(var(--s)*-.16);border-radius:50%;border:1px dashed var(--muted);animation:dspin 4s linear infinite}
  .orb::after{content:"";position:absolute;top:-4px;left:50%;width:8px;height:8px;margin-left:-4px;border-radius:50%;background:var(--accent);box-shadow:0 0 10px var(--accent)}
  .hal{inset:0;border-radius:50%;border:2px solid var(--accent);animation:dhalo 2s ease-out infinite}
  .fl{left:50%;top:50%;width:calc(var(--s)*.3);height:calc(var(--s)*.42);margin:calc(var(--s)*-.21) 0 0 calc(var(--s)*-.15);border-radius:50% 50% 45% 45%/65% 65% 35% 35%;
    background:radial-gradient(ellipse at 50% 80%,#ffe08a,#ff7a3d 55%,transparent 72%);transform-origin:50% 100%;animation:dfl 1.1s ease-in-out infinite alternate}
  .st{color:#ffd36b;font-size:calc(var(--s)*.22);line-height:1;text-shadow:0 0 6px #ffd36b;animation:dtw 2.2s ease-in-out infinite}
  .au{inset:calc(var(--s)*-.16);border-radius:50%;background:conic-gradient(#3fbf7f,#38e1ff,#6fd3c1,#ffd36b,#ff7a3d,#3fbf7f);
    -webkit-mask:radial-gradient(closest-side,transparent 66%,#000 74%,transparent 100%);mask:radial-gradient(closest-side,transparent 66%,#000 74%,transparent 100%);animation:dspin 7s linear infinite;opacity:.9}
  .fr{inset:calc(var(--s)*-.1);border-radius:50%;border:3px dotted #cfefff;box-shadow:0 0 10px #9fdcff88;animation:dspin 12s linear infinite reverse}
  .fl2{color:#dff4ff;font-size:calc(var(--s)*.24);line-height:1;animation:dtw 2.8s ease-in-out infinite}
  .ear{top:calc(var(--s)*-.12);width:calc(var(--s)*.36);height:calc(var(--s)*.38);background:var(--accent);clip-path:polygon(50% 0,100% 100%,0 100%);transform-origin:50% 100%}
  .ear.l{left:4%;transform:rotate(-22deg)}
  .ear.r{right:4%;transform:rotate(22deg);animation:dear 4s ease-in-out infinite}
  .cz{position:absolute;inset:-15%;z-index:2}
  @keyframes dspin{to{transform:rotate(1turn)}}
  @keyframes dhalo{from{transform:scale(1);opacity:.9}to{transform:scale(1.4);opacity:0}}
  @keyframes dfl{from{transform:rotate(var(--r)) translateY(calc(var(--s)*-.36)) scaleY(.75)}to{transform:rotate(var(--r)) translateY(calc(var(--s)*-.4)) scaleY(1.15)}}
  @keyframes dtw{0%,100%{transform:scale(.5);opacity:.2}50%{transform:scale(1.1);opacity:1}}
  @keyframes dear{0%,86%,100%{transform:rotate(22deg)}90%{transform:rotate(34deg)}95%{transform:rotate(16deg)}}
  :global(:root.idle) .dk i{animation-play-state:paused}
  :global(.calm) .dk i{animation:none}
</style>
