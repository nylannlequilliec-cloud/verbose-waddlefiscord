<script module lang="ts">
  import type { Message } from '../lib/api'
  import type { MediaItem } from '../lib/media'

  /** Ce que la liste partage avec chaque ligne (lu à la demande : une ligne ne se redessine que si ce qui la concerne change). */
  export type RowCtx = {
    readonly editingId: string | null
    readonly flashId: string | null
    /** Ligne dont le sélecteur d'emojis ou la confirmation de suppression est ouvert. */
    readonly holdId: string | null
    readonly confirmDel: string | null
    /** Seule ligne atteignable avec Tab (on circule ensuite avec ↑ ↓). */
    readonly rovingId: string | null
    readonly known: Set<string>
    readonly canModerate: boolean
    /** Épingler / désépingler (discussions privées : tout le monde ; salons : gérer les messages). */
    readonly canPin: boolean
    /** Ajouter une nouvelle réaction (sinon on peut seulement rejoindre une réaction existante). */
    readonly canReact: boolean
    /** Serveur du salon (surnoms, couleurs de rôle), null en discussion privée. */
    readonly gid: string | null
    readonly joining: string
    pin(m: Message): void
    startReply(m: Message): void
    startEdit(m: Message): void
    openPicker(m: Message, e: MouseEvent): void
    askDelete(m: Message): void
    cancelDelete(): void
    del(m: Message): void
    copy(m: Message): void
    react(m: Message, emoji: string): void
    jump(id: string): void
    join(code: string): void
    setRoving(id: string): void
    pDown(e: PointerEvent, m: Message): void
    pMove(e: PointerEvent): void
    cancelLp(): void
    /** Visionneuse plein écran (images jointes ou d'aperçu). */
    openMedia(items: MediaItem[], i: number): void
  }

  const INVITE = /fiscord:\/\/invite\/([A-Za-z0-9]{4,16})/
  const fmts: Record<string, Intl.DateTimeFormat> = {}
  const hhmm = (iso: string, h24: boolean) =>
    (fmts[h24 ? '24' : '12'] ??= new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', hour12: !h24 })).format(new Date(iso))
  const fullFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
</script>

<script lang="ts">
  // Une ligne de la liste des messages. Tout ce qui coûte (découpage liens / mentions, invitation, heure)
  // est calculé ici, une fois par message, et recalculé seulement si CE message change.
  // La barre d'actions n'existe que pendant le survol ou le focus de la ligne (des milliers de nœuds en moins).
  import { untrack } from 'svelte'
  import { app, touch } from '../lib/store.svelte'
  import { messageParts, emojiOnly } from '../lib/rich'
  import { openLink } from '../lib/notify'
  import { layer } from '../lib/ui-helpers.svelte'
  import type { Reaction } from '../lib/api'
  import { mediaLike } from '../lib/media'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import Attachments from './Attachments.svelte'
  import Embed from './Embed.svelte'

  let { m, first, day = '', newMark = false, ctx }: { m: Message; first: boolean; day?: string; newMark?: boolean; ctx: RowCtx } = $props()

  /** Arrivé en direct (seuls ceux-là sont animés) : figé à la création de la ligne. */
  const live = untrack(() => app.live.has(m.id))
  const mine = $derived(m.author_id === app.me?.id)
  const who = $derived(ctx.gid ? app.nameIn(ctx.gid, m.author_id) : app.user(m.author_id)?.display_name ?? 'Ancien membre')
  const color = $derived(mine ? null : app.colorIn(ctx.gid, m.author_id))
  /** Auteur bloqué : message replié (comme Discord), dépliable. */
  const blocked = $derived(app.blockedIds.has(m.author_id))
  let unveil = $state(false)
  const parts = $derived(messageParts(m.id + '|' + (m.edited_at ?? ''), m.content, ctx.known, app.me?.username ?? ''))
  const ment = $derived(!mine && app.mentionsMe(m.content, m.conversation_id))
  const invite = $derived(m.content.includes('fiscord://') ? m.content.match(INVITE)?.[1] : undefined)
  const time = $derived(first ? hhmm(m.created_at, app.prefs.h24) : '')
  const canDelete = $derived(mine || ctx.canModerate)
  const hold = $derived(ctx.holdId === m.id)

  // Médias : pièces jointes, aperçus des 3 premiers liens (pas pendant la modification du message).
  const urls = $derived(parts ? [...new Set(parts.filter((p) => p.kind === 'link').map((p) => p.t))].slice(0, 3) : [])
  /** Le message n'est qu'un lien d'image / GIF / vidéo : on n'affiche que le média (comme Discord). */
  const onlyUrl = $derived(urls.length === 1 && m.content.trim() === urls[0])
  let embedMedia = $state<boolean | null>(null)
  const hideText = $derived(onlyUrl && (embedMedia ?? mediaLike(urls[0])))
  const files = $derived(m.attachments?.length ? m.attachments : null)
  const bubble = $derived(!(files || hideText) || (!!m.content.trim() && !hideText))
  // Réglage « Aperçu des liens » coupé : on garde quand même un message qui n'est qu'un GIF / une image.
  const showEmbeds = $derived(urls.length > 0 && ctx.editingId !== m.id && (app.prefs.embeds || (onlyUrl && mediaLike(urls[0]))))
  const big = $derived(app.prefs.bigEmoji && !files && (!parts || parts.every((p) => p.kind === 'emo' || p.kind === 'txt')) && emojiOnly(m.content))
  /** Spoilers ouverts (par index de morceau). */
  let opened = $state<Set<number>>(new Set())
  const spShow = $derived(app.prefs.spoilers === 'show')
  const reveal = (i: number) => { if (!opened.has(i)) opened = new Set([...opened, i]) }
  const profile = (e: Event) => { e.stopPropagation(); app.openProfile(m.author_id, e.currentTarget as Element) }
  const lpH = touch
    ? { onpointerdown: (e: PointerEvent) => ctx.pDown(e, m), onpointermove: (e: PointerEvent) => ctx.pMove(e), onpointerup: () => ctx.cancelLp(), onpointercancel: () => ctx.cancelLp(), onpointerleave: () => ctx.cancelLp(), oncontextmenu: (e: Event) => e.preventDefault() }
    : {}

  // Survol / focus : on ne crée la barre d'actions qu'à ce moment-là.
  let hot = $state(false)
  let flip = $state(false)
  let row = $state<HTMLDivElement>()
  function over(e: PointerEvent) {
    if (hot || touch || e.pointerType !== 'mouse') return
    hot = true
    measure()
  }
  function out(e: PointerEvent) {
    if (!hot || row?.contains(e.relatedTarget as Node)) return
    if (!row?.contains(document.activeElement)) hot = false
  }
  function fin() { if (!touch) { if (!hot) measure(); hot = true } ctx.setRoving(m.id) }
  function fout(e: FocusEvent) { if (!row?.contains(e.relatedTarget as Node) && !row?.matches(':hover')) hot = false }
  // PC : la barre part du coin de la bulle, vers l'espace libre ; s'il manque de place, elle reste sur la bulle.
  function measure() {
    const col = row?.querySelector('.mcol')
    if (!row || !col) return
    const r = row.getBoundingClientRect(), c = col.getBoundingClientRect()
    flip = (mine ? c.left - r.left : r.right - c.right) < 150
  }

  const reactors = (rx: Reaction) => rx.user_ids.map((id) => (ctx.gid ? app.nameIn(ctx.gid, id) : app.user(id)?.display_name ?? 'Ancien membre')).join(', ')
  /** Emoji de serveur <:nom:id> → image (si on connaît ce serveur), sinon :nom:. */
  const custom = (e: string) => { const c = /^<:([A-Za-z0-9_]{2,32}):([0-9a-f-]{36})>$/.exec(e); return c ? { name: c[1], e: app.emojiById[c[2]] } : null }
  const iReacted = (rx: Reaction) => !!app.me && rx.user_ids.includes(app.me.id)
</script>

{#if blocked && !unveil}
<div class="row mrow blk" data-mid={m.id} role="article" aria-label="Message d'une personne bloquée">
  <span class="ava"></span>
  <button type="button" class="blkb" onclick={() => (unveil = true)}>Message d'une personne bloquée · <u>Afficher</u></button>
</div>
{:else}
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div bind:this={row} class="row mrow" class:msg={live} class:me={mine} class:flash={ctx.flashId === m.id} class:editing={ctx.editingId === m.id} class:hold class:fl={flip} class:first
  data-mid={m.id} role="article" aria-label="{who}{time ? ', ' + time : ''}" tabindex={ctx.rovingId === m.id ? 0 : -1}
  onpointerover={over} onpointerout={out} onfocusin={fin} onfocusout={fout}>
  <span class="ava">{#if first}<Avatar name={who} seed={m.author_id} size={32} border={0} onclick={profile} label="Profil de {who}" />{/if}</span>
  <div class="mcol">
    {#if m.reply_to}
      {@const rt = m.reply_to}
      <button type="button" class="rq" onclick={() => ctx.jump(rt.id)} title="Voir le message d'origine"><span aria-hidden="true">↪</span> <b>{ctx.gid ? app.nameIn(ctx.gid, rt.author_id) : app.user(rt.author_id)?.display_name ?? 'Ancien membre'}</b> <span class="rqt">{rt.content || 'Pièce jointe'}{rt.content.length >= 120 ? '…' : ''}</span></button>
    {/if}
    {#if !bubble && first}<div class="mhead"><button type="button" class="who wb" onclick={profile} style:color={color}>{who}</button> <span class="tm">{time}</span>{#if m.pinned}<span class="pinm" title="Épinglé"><Icon name="pin" size={11} /></span>{/if}</div>{/if}
    {#if bubble}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="bub" class:ment class:big
      onpointerdown={touch ? (e) => ctx.pDown(e, m) : undefined} onpointermove={touch ? ctx.pMove : undefined} onpointerup={touch ? ctx.cancelLp : undefined}
      onpointercancel={touch ? ctx.cancelLp : undefined} onpointerleave={touch ? ctx.cancelLp : undefined}
      oncontextmenu={touch ? (e) => e.preventDefault() : undefined}>{#if first}<button type="button" class="who wb" onclick={profile} style:color={color}>{who}</button> <span class="tm">{time}</span>{#if m.pinned}<span class="pinm" title="Épinglé"><Icon name="pin" size={11} /></span>{/if}<br>{:else if m.pinned}<span class="pinm" title="Épinglé"><Icon name="pin" size={11} /></span> {/if}{#if parts}{#each parts as p, i (i)}{#if p.kind === 'sp'}{#if spShow || opened.has(i)}<span class="sp on">{p.t}</span>{:else}<span class="sp" role="button" tabindex="0" title="Spoiler : clique pour voir" onclick={(e) => { e.stopPropagation(); reveal(i) }} onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reveal(i) } }}>{p.t}</span>{/if}{:else if p.kind === 'link'}<a href={p.t} onclick={(e) => { e.preventDefault(); openLink(p.t) }} rel="noopener noreferrer">{p.t}</a>{:else if p.kind === 'at'}<span class="at" class:self={p.self}>{p.t}</span>{:else if p.kind === 'emo'}{@const ce = app.emojiById[p.id ?? '']}{#if ce}<img class="cemo" src={app.fileUrl(ce.url)} alt=":{p.t}:" title=":{p.t}:" loading="lazy">{:else}:{p.t}:{/if}{:else}{p.t}{/if}{/each}{:else}{m.content}{/if}{#if m.edited_at}<span class="edt" title="Modifié le {fullFmt.format(new Date(m.edited_at))}">(modifié)</span>{/if}
      {#if invite}
        <span class="inv">
          <span style="flex:1;min-width:0"><b style="display:block;font-size:13px">Invitation à un serveur</b><span style="font:12px 'JetBrains Mono',monospace;color:var(--muted)">{invite}</span></span>
          <button class="btn" onclick={() => ctx.join(invite)} disabled={!!ctx.joining} style="height:38px;background:#23854f;color:#fff">{ctx.joining === invite ? '…' : 'Rejoindre'}</button>
        </span>
      {/if}
    </div>
    {/if}
    {#if files || showEmbeds}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="media" {...lpH}>
        {#if files}<Attachments list={files} open={ctx.openMedia} />{/if}
        {#if showEmbeds}{#each urls as u (u)}<Embed url={u} open={ctx.openMedia} onmedia={onlyUrl ? (v) => (embedMedia = v) : undefined} />{/each}{/if}
      </div>
    {/if}
    {#if m.reactions?.length}
      <div class="rxs">
        {#each m.reactions as rx (rx.emoji)}
          {@const on = iReacted(rx)}
          <button type="button" class="rx" class:on aria-pressed={on} title={reactors(rx)} aria-label="{custom(rx.emoji) ? ':' + custom(rx.emoji)!.name + ':' : rx.emoji} {rx.user_ids.length} : {reactors(rx)}" onclick={() => ctx.react(m, rx.emoji)}><span class="rxe">{#if custom(rx.emoji)}{@const ce = custom(rx.emoji)!}{#if ce.e}<img class="cemo" src={app.fileUrl(ce.e.url)} alt=":{ce.name}:">{:else}:{ce.name}:{/if}{:else}{rx.emoji}{/if}</span><span>{rx.user_ids.length}</span></button>
        {/each}
        {#if !touch && (hot || hold) && ctx.canReact}<button type="button" class="rx add" title="Ajouter une réaction" aria-label="Ajouter une réaction" onclick={(e) => ctx.openPicker(m, e)}><Icon name="smile" size={15} /></button>{/if}
      </div>
    {/if}
    {#if !touch && (hot || hold)}
      <div class="mact" role="toolbar" aria-label="Actions du message">
        {#if ctx.canReact}<button type="button" class="ab" title="Réagir" aria-label="Réagir" onclick={(e) => ctx.openPicker(m, e)}><Icon name="smile" size={18} /></button>{/if}
        <button type="button" class="ab" title="Répondre" aria-label="Répondre" onclick={() => ctx.startReply(m)}><Icon name="reply" size={18} /></button>
        {#if mine}<button type="button" class="ab" title="Modifier (↑ dans un champ vide)" aria-label="Modifier" onclick={() => ctx.startEdit(m)}><Icon name="edit" size={18} /></button>{/if}
        <button type="button" class="ab" title="Copier le texte" aria-label="Copier le texte" onclick={() => ctx.copy(m)}><Icon name="copy" size={18} /></button>
        {#if ctx.canPin}<button type="button" class="ab" class:pon={m.pinned} title={m.pinned ? 'Désépingler' : 'Épingler'} aria-label={m.pinned ? 'Désépingler' : 'Épingler'} onclick={() => ctx.pin(m)}><Icon name="pin" size={18} /></button>{/if}
        {#if canDelete}<button type="button" class="ab danger" title="Supprimer" aria-label="Supprimer" onclick={() => ctx.askDelete(m)}><Icon name="trash" size={18} /></button>{/if}
      </div>
    {/if}
    {#if !touch && ctx.confirmDel === m.id}
      <div class="cdel" role="alertdialog" aria-label="Supprimer ce message ?" use:layer={{ open: true, close: ctx.cancelDelete, blur: true }}>
        <span>Supprimer ce message pour tout le monde ?</span>
        <button type="button" class="cbtn danger" onclick={() => ctx.del(m)}>Supprimer</button>
        <button type="button" class="cbtn" onclick={ctx.cancelDelete}>Annuler</button>
      </div>
    {/if}
  </div>
</div>
{/if}
{#if newMark}<div class="newdiv" role="separator" aria-label="Nouveaux messages"><span>Nouveaux messages</span></div>{/if}
{#if day}<div class="dsep" role="separator">{day}</div>{/if}

<style>
  .mrow { display: flex; gap: 10px; align-items: flex-end; position: relative; border-radius: 12px; outline-offset: 3px }
  .first { margin-top: 8px }
  .ava { width: 32px; flex-shrink: 0 }
  .mcol { position: relative; max-width: 78%; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 3px }
  .me .mcol { align-items: flex-end }
  .bub { border-radius: 16px; padding: 9px 13px; font-size: 14px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; max-width: 100%; transition: box-shadow calc(.3s * var(--spd)) var(--ease), border-color .2s }
  .bub.ment { border-color: var(--accent); box-shadow: inset 3px 0 0 var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--surface2)) }
  .who, .tm { font-size: 12px }
  .mhead { padding: 0 4px; color: var(--muted) }
  .mhead .who { color: var(--text) }
  .media { display: flex; flex-direction: column; gap: 6px; align-items: inherit; max-width: 100% }
  :global(.t) .media { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none }
  .tm { opacity: .85 }
  .bub a { color: inherit; text-decoration: underline }
  .bub.big { font-size: 2.6em; line-height: 1.2; background: none !important; border-color: transparent !important; box-shadow: none !important; padding: 2px 4px }
  .bub.big .who, .bub.big .tm { font-size: 14px }
  /* Décorations d'avatar dans le chat : figées, animées seulement au survol du message (comme Discord). */
  .ava :global(.dk *) { animation-play-state: paused }
  .row:hover .ava :global(.dk *), .row:focus-within .ava :global(.dk *) { animation-play-state: running }
  .wb { all: unset; cursor: pointer; font-weight: 700; font-size: 12px }
  .wb:hover { text-decoration: underline }
  .wb:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px }
  .sp { background: color-mix(in srgb, var(--text) 85%, transparent); color: transparent; border-radius: 4px; padding: 0 2px; cursor: pointer; transition: background .2s, color .2s; user-select: none }
  .sp:hover { background: color-mix(in srgb, var(--text) 70%, transparent) }
  .sp.on { background: color-mix(in srgb, var(--text) 12%, transparent); color: inherit; cursor: auto; user-select: text }
  .flash .bub, .editing .bub { box-shadow: 0 0 0 2px var(--accent), 0 0 18px color-mix(in srgb, var(--accent) 45%, transparent) }
  .me.flash .bub, .me.editing .bub { box-shadow: 0 0 0 2px var(--text) }
  .at { font-weight: 700; color: color-mix(in srgb, var(--accent) 72%, var(--text)) }
  .at.self { background: color-mix(in srgb, var(--accent) 22%, transparent); border-radius: 5px; padding: 0 3px }
  .me .at { color: inherit; text-decoration: underline }
  .pinm { display: inline-grid; vertical-align: -1px; margin-left: 5px; color: var(--accent) }
  .ab.pon { color: var(--accent) }
  .blk { align-items: center }
  .blkb { border: 0; background: none; color: var(--muted); font: italic 13px Inter, sans-serif; cursor: pointer; padding: 4px 6px; border-radius: 8px }
  .blkb:hover { background: var(--surface2); color: var(--text) }
  .rxe :global(.cemo) { width: 18px; height: 18px; vertical-align: middle }
  .bub.big :global(.cemo) { width: 48px; height: 48px }
  .edt { font-size: 12px; opacity: .7; white-space: nowrap; margin-left: 5px }
  .inv { display: flex; align-items: center; gap: 10px; margin-top: 8px; padding: 10px; border-radius: 12px; background: var(--bg); color: var(--text); white-space: normal }
  :global(.t) .bub { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none }

  /* citation au-dessus de la bulle */
  .rq { display: flex; align-items: baseline; gap: 4px; max-width: 100%; border: 0; border-left: 2px solid var(--accent); border-radius: 4px; background: transparent; color: var(--muted); font: 12px Inter, sans-serif; padding: 2px 8px; cursor: pointer; text-align: left; min-width: 0; transition: color .2s, background .2s }
  .rq b { color: var(--text); font-weight: 600; flex-shrink: 0 }
  .rqt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0 }
  .me .rq { border-left: 0; border-right: 2px solid var(--accent); text-align: right }

  /* réactions */
  .rxs { display: flex; flex-wrap: wrap; gap: 4px }
  .me .rxs { justify-content: flex-end }
  .rx { position: relative; height: 28px; min-width: 40px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface2); color: var(--text); font: 600 12px Inter, sans-serif; display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer; transition: transform calc(.18s * var(--spd)) var(--ease), border-color .2s, background .2s }
  .rx:active { transform: scale(.92) }
  .rx.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 22%, var(--surface2)) }
  .rxe { font-size: 15px; line-height: 1 }
  .rx.add { color: var(--muted); min-width: 34px; animation: actIn calc(.25s * var(--spd)) var(--ease) both }
  .me .rx.add { order: -1 }
  :global(.t) .rx { height: 34px; min-width: 48px; font-size: 13px }
  :global(.t) .rx::before { content: ""; position: absolute; inset: -5px -2px }

  /* barre d'actions (PC), créée au survol */
  .mact { position: absolute; top: -16px; left: calc(100% - 28px); z-index: 3; display: flex; gap: 2px; padding: 3px; border-radius: 12px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 8px 22px rgba(0, 0, 0, .35); animation: actIn calc(.25s * var(--spd)) var(--ease) both }
  .me .mact { left: auto; right: calc(100% - 28px) }
  .fl .mact { left: auto; right: -6px }
  .me.fl .mact { right: auto; left: -6px }
  .ab { width: 32px; height: 30px; border: 0; border-radius: 9px; background: transparent; color: var(--muted); display: grid; place-items: center; cursor: pointer; transition: background .15s, color .15s, transform calc(.15s * var(--spd)) var(--ease) }
  @keyframes actIn { from { opacity: 0; transform: translateY(5px) scale(.94) } to { opacity: 1; transform: none } }
  @media (hover: hover) {
    .rq:hover { color: var(--text); background: var(--surface2) }
    .rx:hover { border-color: var(--accent); transform: translateY(-1px) }
    .ab:hover { background: var(--surface2); color: var(--text); transform: translateY(-1px) }
    .ab.danger:hover { color: var(--danger) }
  }
  .cdel { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 12px; background: var(--surface); border: 1px solid var(--danger); font-size: 13px; animation: up calc(.25s * var(--spd)) var(--ease) both }
  .cbtn { height: 30px; padding: 0 12px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface2); color: var(--text); font: 600 13px Inter, sans-serif; cursor: pointer }
  .cbtn.danger { background: #c4343a; border-color: #c4343a; color: #fff }

  /* séparateurs : jour, nouveaux messages */
  .dsep { align-self: center; font-size: 12px; color: var(--muted); padding: 6px 12px; border-radius: 999px; background: var(--surface2); margin: 8px 0 }
  .newdiv { display: flex; align-items: center; gap: 8px; margin: 10px 0 2px; color: var(--accent); font: 700 12px Inter, sans-serif; text-transform: uppercase; letter-spacing: .06em; animation: side calc(.5s * var(--spd)) var(--ease) both }
  .newdiv::before { content: ""; flex: 1; height: 2px; border-radius: 1px; background: linear-gradient(90deg, transparent, var(--accent)) }
  .newdiv span { padding: 2px 8px; border-radius: 6px; background: var(--accent); color: var(--on-accent) }
</style>
