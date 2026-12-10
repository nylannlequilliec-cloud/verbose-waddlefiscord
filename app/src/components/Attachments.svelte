<script lang="ts">
  // Pièces jointes d'un message : images en grille (place réservée d'après largeur / hauteur, pas de saut),
  // vidéos avec lecteur, autres fichiers en carte (nom, taille, télécharger).
  import type { Attachment } from '../lib/api'
  import { fileUrl, fmtSize, gifStill, kindOf, type MediaItem } from '../lib/media'
  import { openLink } from '../lib/notify'
  import Icon from './Icon.svelte'

  let { list, open }: { list: Attachment[]; open: (items: MediaItem[], i: number) => void } = $props()

  /** Taille max d'une image seule. */
  const W = 420, H = 350
  const imgs = $derived(list.filter((a) => kindOf(a.mime) === 'image'))
  const vids = $derived(list.filter((a) => kindOf(a.mime) === 'video'))
  const files = $derived(list.filter((a) => { const k = kindOf(a.mime); return k === 'file' || k === 'audio' }))
  const items = $derived(imgs.map((a): MediaItem => ({ src: fileUrl(a.url), original: fileUrl(a.url), name: a.filename, w: a.width, h: a.height })))
  /** Largeur d'affichage d'une image seule : pas plus grande qu'en vrai, ni plus haute que H. */
  const single = (a: Attachment) => (a.width && a.height ? Math.max(60, Math.min(W, a.width, (H * a.width) / a.height)) : 0)
  const ext = (n: string) => (n.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? '').toUpperCase()
  const loaded = (e: Event) => (e.currentTarget as HTMLElement).classList.add('ok')
</script>

<div class="att">
  {#if imgs.length === 1}
    {@const a = imgs[0]}
    {@const w = single(a)}
    <button type="button" class="cell one" style:width={w ? w + 'px' : undefined} style:aspect-ratio={w ? `${a.width} / ${a.height}` : undefined} onclick={() => open(items, 0)} aria-label="Agrandir {a.filename}">
      <img src={items[0].src} alt={a.filename} loading="lazy" decoding="async" onload={loaded} class:free={!w} use:gifStill={a.mime === 'image/gif'} />
    </button>
  {:else if imgs.length > 1}
    <div class="grid n{Math.min(imgs.length, 5)}">
      {#each imgs as a, i (a.id)}
        <button type="button" class="cell" onclick={() => open(items, i)} aria-label="Agrandir {a.filename}">
          <img src={items[i].src} alt={a.filename} loading="lazy" decoding="async" onload={loaded} use:gifStill={a.mime === 'image/gif'} />
        </button>
      {/each}
    </div>
  {/if}
  {#each vids as a (a.id)}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video class="vid" controls preload="metadata" playsinline src={fileUrl(a.url)}
      style:width={a.width && a.height ? Math.min(W, a.width, (H * a.width) / a.height) + 'px' : W + 'px'}
      style:aspect-ratio={a.width && a.height ? `${a.width} / ${a.height}` : '16 / 9'}></video>
  {/each}
  {#each files as a (a.id)}
    <div class="file">
      <span class="aic" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 3h8l5 5v13H6z" /><path d="M14 3v5h5" /></svg>
        {#if ext(a.filename)}<b>{ext(a.filename)}</b>{/if}
      </span>
      <span class="fmeta">
        <button type="button" class="fname" title={a.filename} onclick={() => openLink(fileUrl(a.url))}>{a.filename}</button>
        <span class="fsize">{fmtSize(a.size)}</span>
        {#if kindOf(a.mime) === 'audio'}<audio controls preload="none" src={fileUrl(a.url)}></audio>{/if}
      </span>
      <button type="button" class="dl" onclick={() => openLink(fileUrl(a.url))} aria-label="Télécharger {a.filename}" title="Télécharger"><Icon name="download" size={20} /></button>
    </div>
  {/each}
</div>

<style>
  .att { display: flex; flex-direction: column; gap: 6px; max-width: 100%; align-items: inherit }
  .cell { position: relative; display: block; padding: 0; border: 0; border-radius: 14px; overflow: hidden; cursor: zoom-in; max-width: 100%; background: var(--surface2) }
  .cell::before { content: ""; position: absolute; inset: 0; background: linear-gradient(100deg, transparent 30%, rgba(255, 255, 255, .08) 50%, transparent 70%); transform: translateX(-100%); animation: shimmer 1.4s ease-in-out infinite }
  .cell:has(:global(img.ok))::before { display: none }
  .cell img { display: block; width: 100%; height: 100%; object-fit: cover; opacity: 0; transform: scale(1.04); transition: opacity calc(.5s * var(--spd)) ease, transform calc(.6s * var(--spd)) var(--ease) }
  .cell img.free { width: auto; height: auto; max-width: 100%; max-height: 350px }
  .cell :global(img.ok) { opacity: 1; transform: none }
  .cell::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .06); pointer-events: none; transition: background .25s }
  .grid { display: grid; gap: 4px; width: 420px; max-width: 100%; border-radius: 14px; overflow: hidden }
  .grid .cell { border-radius: 4px; aspect-ratio: 1 }
  .n2 { grid-template-columns: 1fr 1fr }
  .n3 { grid-template-columns: 2fr 1fr; grid-template-rows: 1fr 1fr; aspect-ratio: 3 / 2 }
  .n3 .cell { aspect-ratio: auto }
  .n3 .cell:first-child { grid-row: span 2 }
  .n4 { grid-template-columns: 1fr 1fr }
  .n5 { grid-template-columns: repeat(3, 1fr) }
  .vid { display: block; max-width: 100%; border-radius: 14px; background: #000 }
  .file { display: flex; align-items: center; gap: 12px; width: 320px; max-width: 100%; padding: 10px 10px 10px 12px; border-radius: 14px; background: var(--surface2); border: 1px solid var(--border); animation: side calc(.45s * var(--spd)) var(--ease) both }
  .aic { position: relative; width: 40px; height: 46px; flex-shrink: 0; display: grid; place-items: center; border-radius: 10px; background: color-mix(in srgb, var(--accent) 18%, var(--surface)); color: var(--accent) }
  .aic b { position: absolute; bottom: 3px; font: 800 8px Inter, sans-serif; letter-spacing: .03em; color: var(--text) }
  .fmeta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px }
  .fname { padding: 0; border: 0; background: none; color: var(--accent); font: 600 14px Inter, sans-serif; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer }
  .fsize { font-size: 12px; color: var(--muted) }
  .fmeta audio { width: 100%; height: 34px; margin-top: 4px }
  .dl { width: 40px; height: 40px; flex-shrink: 0; border: 0; border-radius: 12px; background: transparent; color: var(--muted); display: grid; place-items: center; cursor: pointer; transition: background .2s, color .2s, transform calc(.2s * var(--spd)) var(--ease) }
  .dl:active { transform: scale(.9) }
  @media (hover: hover) {
    .cell:hover::after { background: rgba(255, 255, 255, .06) }
    .cell:hover :global(img.ok) { transform: scale(1.02) }
    .fname:hover { text-decoration: underline }
    .dl:hover { background: var(--surface); color: var(--accent); transform: translateY(-2px) }
  }
  @keyframes shimmer { to { transform: translateX(100%) } }
</style>
