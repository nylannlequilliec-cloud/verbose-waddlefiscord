<script lang="ts">
  // Avatar : photo de profil (sinon initiales), décoration, pastille de statut (statut partagé).
  // `seed` est souvent l'id de la personne : on retrouve alors sa photo et son statut tout seul.
  // `onclick` : l'avatar devient cliquable (ouvre la carte de profil, par exemple).
  import { app } from '../lib/store.svelte'
  import { ini, col } from '../lib/util'
  import Deco from './Deco.svelte'
  let { name, seed = name, id = undefined, size = 34, font = 12, ring = 'var(--surface)', border = 2, dot = '', style = '', deco = undefined, decoCode = undefined, src = undefined, onclick = undefined, label = undefined }:
    { name: string; seed?: string; id?: string; size?: number; font?: number; ring?: string; border?: number; dot?: string; style?: string
      deco?: string; decoCode?: string; src?: string; onclick?: (e: MouseEvent | KeyboardEvent) => void; label?: string } = $props()

  const uid = $derived(id ?? seed)
  const u = $derived(app.user(uid))
  const isMe = $derived(!!app.me && uid === app.me.id)
  const prof = $derived(size >= 28 && u ? (isMe ? app.profileOf(uid) : app.profiles[uid]) : undefined)
  let broken = $state(false)
  // Photo : celle de la personne (à jour via les événements), sinon celle de son profil chargé.
  const url = $derived(u?.avatar_url !== undefined ? u.avatar_url : app.profiles[uid]?.avatar_url)
  const img = $derived(src ?? (url && !broken ? app.fileUrl(url) : ''))
  const kind = $derived(deco ?? prof?.deco ?? (isMe ? app.look.deco : 'none'))
  // Décos : à partir de 28 px ; le code perso (iframe) seulement sur les grands avatars.
  const showDeco = $derived(size >= 28 && !!kind && kind !== 'none' && (kind !== 'custom' || size >= 64))
  const dotColor = $derived(dot ? (u ? app.statusColor(uid) : dot) : '')
  // Forme en plus de la couleur (lisible par les daltoniens) : lune = absent, tiret = ne pas déranger, anneau = hors ligne.
  const dotKind = $derived(dot && u ? app.statusOf(uid) : 'online')
  $effect(() => { if (u && size >= 28) app.wantProfile(uid) })
  $effect(() => { void url; broken = false })
  function key(e: KeyboardEvent) { if (onclick && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); onclick(e) } }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<span class="fz-av" class:click={!!onclick} role={onclick ? 'button' : undefined} tabindex={onclick ? 0 : undefined}
  aria-label={onclick ? (label ?? `Profil de ${name}`) : undefined} aria-hidden={onclick ? undefined : 'true'}
  onclick={onclick ? (e) => { e.stopPropagation(); onclick(e) } : undefined} onkeydown={onclick ? key : undefined}
  style="width:{size}px;height:{size}px;{style}">
  {#if showDeco}<Deco {kind} {size} code={decoCode ?? prof?.custom_deco_code ?? ''} />{/if}
  <span class="fz-face" style="font-size:{font}px;background:{img ? 'var(--surface2)' : col(seed)};border:{border}px solid {ring}">
    {#if img}<img src={img} alt="" loading="lazy" decoding="async" draggable="false" onerror={() => (broken = true)}>{:else}{ini(name)}{/if}
  </span>
  {#if dotColor}<span class="fz-dot st-{dotKind}" style="width:{Math.max(10, size / 3.4)}px;height:{Math.max(10, size / 3.4)}px;background:{dotColor};--ring:{ring}"></span>{/if}
</span>

<style>
  .fz-av{position:relative;flex-shrink:0;display:inline-block;border-radius:50%;isolation:isolate}
  .fz-face{position:relative;z-index:1;width:100%;height:100%;border-radius:50%;display:grid;place-items:center;font-weight:700;color:#0d0e12;overflow:hidden}
  .fz-face img{width:100%;height:100%;object-fit:cover;display:block}
  .fz-dot{position:absolute;right:-2px;bottom:-2px;z-index:3;border-radius:50%;border:2px solid var(--ring,var(--surface));transition:background .3s}
  .fz-dot::after{content:'';position:absolute;background:var(--ring,var(--surface));display:none}
  .st-idle::after{display:block;width:62%;height:62%;left:-10%;top:-10%;border-radius:50%}
  .st-dnd::after{display:block;width:64%;height:24%;left:18%;top:38%;border-radius:2px}
  .st-offline::after,.st-invisible::after{display:block;width:44%;height:44%;left:28%;top:28%;border-radius:50%}
  .click{cursor:pointer;transition:transform calc(.2s*var(--spd)) var(--ease)}
  .click:hover{transform:scale(1.06)}
  .click:active{transform:scale(.94)}
</style>
