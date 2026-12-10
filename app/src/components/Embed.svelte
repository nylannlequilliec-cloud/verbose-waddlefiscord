<script lang="ts">
  // Aperçu d'un lien sous un message (façon Discord) : carte avec barre de couleur, image / GIF directs,
  // vidéo, ou YouTube « léger » (vignette + bouton lecture, le lecteur ne se charge qu'au clic).
  import type { Unfurl } from '../lib/api'
  import { cachedUnfurl, getUnfurl, gifStill, isGifUrl, proxyImg, type MediaItem } from '../lib/media'
  import { openLink } from '../lib/notify'

  let { url, open, onmedia }: { url: string; open: (items: MediaItem[], i: number) => void; onmedia?: (media: boolean) => void } = $props()

  let data = $state<Unfurl | null | undefined>(undefined)
  let img = $state('')
  let playing = $state(false)

  $effect(() => {
    const u = url
    let alive = true
    const set = (d: Unfurl | null) => {
      if (!alive) return
      data = d
      onmedia?.(!!d && (d.kind === 'image' || d.kind === 'video'))
      const src = d?.kind === 'youtube' ? d.image || (d.video_id ? `https://i.ytimg.com/vi/${d.video_id}/hqdefault.jpg` : '') : d?.image || (d?.kind === 'image' ? d.url : '')
      if (!src) return
      // Image passée par le serveur ; à défaut (GIF, vignette YouTube), l'adresse d'origine.
      proxyImg(src).then((b) => { if (alive) img = b }, () => { if (alive && (d!.kind === 'image' || d!.kind === 'youtube')) img = src })
    }
    const c = cachedUnfurl(u)
    if (c !== undefined) set(c)
    else getUnfurl(u).then(set)
    return () => { alive = false }
  })

  const color = $derived(data?.color && /^#[0-9a-f]{3,8}$/i.test(data.color) ? data.color : data?.kind === 'youtube' ? '#ff3b30' : 'var(--accent)')
  const big = $derived(!!data && !data.description)
  const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return '' } }
  const loaded = (e: Event) => (e.currentTarget as HTMLElement).classList.add('ok')
  const go = (e: MouseEvent) => { e.preventDefault(); openLink(data?.url || url) }
  const zoom = () => open([{ src: img, original: data?.url || url, name: data?.title || host(url) || 'Image', w: data?.width, h: data?.height }], 0)
</script>

{#if data}
  {#if data.kind === 'image'}
    <button type="button" class="pic" onclick={zoom} aria-label="Agrandir l'image" disabled={!img}
      style:aspect-ratio={data.width && data.height ? `${data.width} / ${data.height}` : undefined}
      style:width={data.width && data.height ? Math.min(400, data.width, (300 * data.width) / data.height) + 'px' : undefined}>
      {#if img}<img src={img} alt={data.title || ''} decoding="async" onload={loaded} use:gifStill={isGifUrl(data.url || url)} />{/if}
    </button>
  {:else if data.kind === 'video'}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video class="vid" src={data.url} controls preload="metadata" playsinline></video>
  {:else}
    <div class="emb" style:--c={color} class:yt={data.kind === 'youtube'}>
      <div class="txt">
        <span class="site">{data.site_name || host(data.url || url)}</span>
        {#if data.title}<a class="ttl" href={data.url || url} onclick={go} rel="noopener noreferrer">{data.title}</a>{/if}
        {#if data.description && data.kind !== 'youtube'}<p class="desc">{data.description}</p>{/if}
      </div>
      {#if data.kind === 'youtube' && data.video_id}
        <div class="ytbox">
          {#if playing}
            <iframe src="https://www.youtube-nocookie.com/embed/{data.video_id}?autoplay=1" title={data.title || 'Vidéo YouTube'} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>
          {:else}
            <button type="button" class="play" onclick={() => (playing = true)} aria-label="Lire la vidéo">
              {#if img}<img src={img} alt="" decoding="async" onload={loaded} />{/if}
              <span class="pb" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z" /></svg></span>
            </button>
          {/if}
        </div>
      {:else if img}
        {#if big}
          <button type="button" class="bigimg" onclick={zoom} aria-label="Agrandir l'image"><img src={img} alt="" decoding="async" onload={loaded} /></button>
        {:else}
          <button type="button" class="thumb" onclick={zoom} aria-label="Agrandir l'image"><img src={img} alt="" decoding="async" onload={loaded} /></button>
        {/if}
      {/if}
    </div>
  {/if}
{/if}

<style>
  img { display: block; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity calc(.5s * var(--spd)) ease, transform calc(.6s * var(--spd)) var(--ease); transform: scale(1.03) }
  img:global(.ok) { opacity: 1; transform: none }
  button { padding: 0; border: 0; cursor: pointer; background: var(--surface2); overflow: hidden }
  .pic { display: block; max-width: 100%; border-radius: 14px; cursor: zoom-in; animation: up calc(.4s * var(--spd)) var(--ease) both }
  .pic img { height: auto; max-height: 300px }
  .pic[style*="aspect-ratio"] img { height: 100% }
  .vid { display: block; width: 400px; max-width: 100%; aspect-ratio: 16 / 9; border-radius: 14px; background: #000 }
  .emb { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px 12px; width: 432px; max-width: 100%; padding: 10px 12px 12px 14px; border-radius: 6px 14px 14px 6px; background: var(--surface2); border: 1px solid var(--border); border-left: 4px solid var(--c); text-align: left; animation: side calc(.5s * var(--spd)) var(--ease) both }
  .txt { min-width: 0; display: flex; flex-direction: column; gap: 4px }
  .site { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .ttl { font: 700 15px/1.3 Inter, sans-serif; color: var(--c); text-decoration: none; overflow-wrap: anywhere }
  .emb:not(.yt) .ttl { color: var(--text) }
  .desc { margin: 0; font-size: 13px; line-height: 1.45; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; white-space: normal }
  .thumb { width: 80px; height: 80px; border-radius: 10px; cursor: zoom-in }
  .bigimg { grid-column: 1 / -1; width: 100%; aspect-ratio: 1.91; max-height: 240px; border-radius: 10px; cursor: zoom-in }
  .ytbox { grid-column: 1 / -1; position: relative; width: 100%; aspect-ratio: 16 / 9; border-radius: 10px; overflow: hidden; background: #000 }
  .ytbox iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; animation: up calc(.4s * var(--spd)) var(--ease) both }
  .play { position: absolute; inset: 0; width: 100%; height: 100%; display: grid; place-items: center; background: #111 }
  .play img { position: absolute; inset: 0 }
  .pb { position: relative; width: 68px; height: 48px; border-radius: 14px; display: grid; place-items: center; background: rgba(20, 20, 20, .8); color: #fff; box-shadow: 0 8px 24px rgba(0, 0, 0, .5); transition: transform calc(.3s * var(--spd)) var(--ease), background .2s }
  .play:active .pb { transform: scale(.9) }
  @media (hover: hover) {
    .ttl:hover { text-decoration: underline }
    .play:hover .pb { background: #ff3b30; transform: scale(1.12) }
    .play:hover img, .bigimg:hover img, .pic:hover img { transform: scale(1.03) }
  }
</style>
