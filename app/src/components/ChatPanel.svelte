<script lang="ts">
  // Liste des messages + champ de saisie, pour une discussion privée comme pour un salon de serveur.
  // Chat riche : réponses, modification, suppression, réactions emoji, mentions @pseudo, copie.
  // PC : barre d'actions au survol ; tactile : appui long → feuille d'actions en bas de l'écran.
  import { app, touch } from '../lib/store.svelte'
  import Avatar from './Avatar.svelte'
  import { fmtDay } from '../lib/util'
  import { tick } from 'svelte'
  import { copyText, openLink } from '../lib/notify'
  import { EMOJIS, pushRecent, quickEmojis, recentEmojis, splitMentions } from '../lib/rich'
  import type { Message, Reaction, User } from '../lib/api'

  let { convId, placeholder = 'Écris un message…', empty = 'Aucun message. Lance la discussion !' }: { convId: string; placeholder?: string; empty?: string } = $props()

  let err = $state('')
  let sending = $state(false)
  let scroller = $state<HTMLDivElement>()
  let ta = $state<HTMLTextAreaElement>()
  let lastTyping = 0
  let loadingOlder = false
  let noMore = $state<Record<string, boolean>>({})
  /** Nombre de messages affichés (les plus récents). On en ajoute en remontant. */
  let shown = $state(80)
  let joining = $state('')

  // --- chat riche
  let replyTo = $state<Message | null>(null)
  let editing = $state<Message | null>(null)
  let editText = $state('')
  let confirmDel = $state<string | null>(null)
  let picker = $state<{ m: Message; x: number; y: number } | null>(null)
  let sheet = $state<Message | null>(null)
  let sheetMore = $state(false)
  let flash = $state<string | null>(null)
  let recents = $state(recentEmojis())
  let quick = $state(quickEmojis(6))
  // Mentions : liste filtrée en tapant @
  let atQuery = $state<string | null>(null)
  let atIdx = $state(0)
  let guildMembers = $state<{ gid: string; users: User[] } | null>(null)

  const list = $derived(app.msgs[convId])
  const typers = $derived.by(() => {
    const t = app.typing[convId]
    if (!t || !app.prefs.typing) return ''
    const names = Object.keys(t).filter((id) => id !== app.me?.id).map((id) => app.user(id)?.display_name ?? '?')
    if (!names.length) return ''
    return names.length === 1 ? `${names[0]} écrit` : names.length === 2 ? `${names[0]} et ${names[1]} écrivent` : 'Plusieurs personnes écrivent'
  })
  const draft = $derived(app.drafts[convId] ?? '')
  const value = $derived(editing ? editText : draft)

  $effect(() => { convId; shown = 80; err = ''; replyTo = null; editing = null; confirmDel = null; picker = null; sheet = null; atQuery = null })
  // Le message cité ou en cours de modification a été supprimé (par quelqu'un d'autre) : on oublie.
  $effect(() => {
    const ids = new Set((list ?? []).map((m) => m.id))
    if (replyTo && !ids.has(replyTo.id)) replyTo = null
    if (editing && !ids.has(editing.id)) { editing = null; editText = '' }
    if (sheet && !ids.has(sheet.id)) sheet = null
  })

  /** Salon de serveur : le serveur, pour les droits de modération et la liste des membres. */
  const guild = $derived(app.guilds.find((g) => g.channels.some((c) => c.conversation_id === convId)))
  const canModerate = $derived(guild?.my_role === 'owner' || guild?.my_role === 'admin')
  const isMine = (id: string) => id === app.me?.id
  const canDelete = (m: Message) => isMine(m.author_id) || canModerate
  const nameOf = (id: string) => app.user(id)?.display_name ?? 'Ancien membre'

  const timeFmt = $derived(new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', hour12: !app.prefs.h24 }))
  const timeCache = new Map<string, string>()
  function hhmm(id: string, iso: string) {
    const k = id + (app.prefs.h24 ? '' : 'a')
    let v = timeCache.get(k)
    if (!v) { v = timeFmt.format(new Date(iso)); timeCache.set(k, v) }
    return v
  }
  const fullFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })

  const INVITE = /fiscord:\/\/invite\/([A-Za-z0-9]{4,16})/
  const rows = $derived.by(() => {
    const src = list ?? []
    const slice = src.slice(Math.max(0, src.length - shown))
    const out: { kind: 'day' | 'msg'; key: string; day?: string; m?: (typeof src)[number]; first?: boolean; live?: boolean; invite?: string }[] = []
    let prevDay = ''
    let prevAuthor = ''
    let prevTime = 0
    for (const m of slice) {
      const t = Date.parse(m.created_at)
      const d = m.created_at.slice(0, 10)
      if (d !== prevDay) { out.push({ kind: 'day', key: 'd' + d, day: fmtDay(m.created_at) }); prevDay = d; prevAuthor = '' }
      // Une réponse rouvre toujours un bloc (avec nom et heure) : la citation s'affiche au-dessus.
      const first = m.author_id !== prevAuthor || t - prevTime > 5 * 60_000 || !!m.reply_to
      out.push({ kind: 'msg', key: m.id, m, first, live: app.live.has(m.id), invite: m.content.match(INVITE)?.[1] })
      prevAuthor = m.author_id; prevTime = t
    }
    return out.reverse()
  })

  // --- mentions
  const candidates = $derived.by((): User[] => {
    const c = app.convs.find((x) => x.id === convId)
    if (c) return c.members
    return guild && guildMembers?.gid === guild.id ? guildMembers.users : []
  })
  const known = $derived(new Set([...Object.values(app.people), ...candidates].map((u) => u.username)))
  const atList = $derived.by(() => {
    if (atQuery === null) return []
    const q = atQuery.toLowerCase()
    return candidates
      .filter((u) => u.id !== app.me?.id && (u.username.startsWith(q) || u.display_name.toLowerCase().startsWith(q)))
      .slice(0, 6)
  })
  function ensureMembers() {
    const g = guild?.id
    if (!g || guildMembers?.gid === g) return
    guildMembers = { gid: g, users: [] }
    app.members(g).then((l) => { if (guildMembers?.gid === g) guildMembers = { gid: g, users: l.map((x) => x.user) } }).catch(() => { guildMembers = null })
  }
  function detectAt() {
    if (!ta) return
    const before = ta.value.slice(0, ta.selectionStart ?? ta.value.length)
    const m = before.match(/(?:^|\s)@([a-z0-9_.]{0,24})$/i)
    const q = m ? m[1] : null
    if (q !== atQuery) { atQuery = q; atIdx = 0 }
    if (q !== null) ensureMembers()
  }
  async function pickMention(u: User) {
    if (!ta) return
    const pos = ta.selectionStart ?? ta.value.length
    const before = ta.value.slice(0, pos).replace(/@([a-z0-9_.]{0,24})$/i, '@' + u.username + ' ')
    setValue(before + ta.value.slice(pos))
    atQuery = null
    await tick()
    ta.focus()
    ta.setSelectionRange(before.length, before.length)
  }

  function setDraft(v: string) { app.drafts[convId] = v }
  function setValue(v: string) { if (editing) editText = v; else setDraft(v) }

  async function submit(e: Event) {
    e.preventDefault()
    if (sending) return
    if (editing) return saveEdit()
    const text = draft.trim()
    if (!text) return
    sending = true; err = ''
    try {
      await app.send(text, convId, replyTo?.id)
      setDraft('')
      replyTo = null
      await tick()
      scroller?.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (x) {
      err = (x as Error).message
    } finally {
      sending = false
    }
  }

  async function saveEdit() {
    const m = editing
    if (!m) return
    const text = editText.trim()
    if (!text) { err = 'Message vide : supprime-le plutôt.'; return }
    if (text === m.content) { cancelEdit(); return }
    sending = true; err = ''
    try { await app.editMessage(m.id, text); cancelEdit() } catch (x) { err = (x as Error).message } finally { sending = false }
  }

  async function startEdit(m: Message) {
    closeAll()
    replyTo = null
    editing = m
    editText = m.content
    await tick()
    ta?.focus()
    ta?.setSelectionRange(editText.length, editText.length)
  }
  function cancelEdit() { editing = null; editText = ''; err = '' }
  async function startReply(m: Message) {
    closeAll()
    if (editing) cancelEdit()
    replyTo = m
    await tick()
    ta?.focus()
  }

  function onKey(e: KeyboardEvent) {
    if (atList.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); atIdx = (atIdx + (e.key === 'ArrowDown' ? 1 : atList.length - 1)) % atList.length; return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMention(atList[atIdx]); return }
      if (e.key === 'Escape') { e.preventDefault(); atQuery = null; return }
    }
    if (e.key === 'Escape') {
      if (editing) { e.preventDefault(); cancelEdit() } else if (replyTo) { e.preventDefault(); replyTo = null }
      return
    }
    // PC : flèche haut dans un champ vide = modifier son dernier message.
    if (e.key === 'ArrowUp' && !touch && !value && !editing) {
      const last = [...(list ?? [])].reverse().find((m) => isMine(m.author_id))
      if (last) { e.preventDefault(); startEdit(last) }
      return
    }
    // Sur téléphone, Entrée fait un retour à la ligne : on envoie avec le bouton.
    if (e.key === 'Enter' && !e.shiftKey && app.prefs.enter && !touch) submit(e)
  }
  function onInput(e: Event) {
    setValue((e.currentTarget as HTMLTextAreaElement).value)
    detectAt()
    if (editing) return
    const now = Date.now()
    if (now - lastTyping > 2500) { lastTyping = now; app.sendTyping() }
  }
  async function onScroll() {
    if (!scroller || loadingOlder) return
    if (scroller.scrollHeight + scroller.scrollTop - scroller.clientHeight < 120) {
      const total = list?.length ?? 0
      if (shown < total) { shown += 80; return }
      if (noMore[convId]) return
      loadingOlder = true
      const id = convId
      try { if (await app.loadOlder(id)) shown += 50; else noMore[id] = true } catch { /* réessai au prochain scroll */ } finally { loadingOlder = false }
    }
  }
  async function join(code: string) {
    joining = code; err = ''
    try { await app.joinGuild(code) } catch (x) { err = (x as Error).message } finally { joining = '' }
  }
  // Liens cliquables (ouverts dans le navigateur du système) et @mentions mises en valeur.
  const URL_RE = /(https?:\/\/[^\s<]+)/g
  function parts(text: string) {
    const out: { kind: 'link' | 'at' | 'txt'; t: string; self?: boolean }[] = []
    text.split(URL_RE).forEach((p, i) => {
      if (i % 2 === 1) { out.push({ kind: 'link', t: p }); return }
      for (const s of splitMentions(p, (u) => known.has(u))) {
        out.push({ kind: s.at ? 'at' : 'txt', t: s.t, self: s.at && s.t.slice(1).toLowerCase() === app.me?.username })
      }
    })
    return out
  }

  // --- actions
  function closeAll() { picker = null; sheet = null; sheetMore = false; confirmDel = null }
  async function react(m: Message, emoji: string) {
    pushRecent(emoji)
    recents = recentEmojis(); quick = quickEmojis(6)
    picker = null; sheet = null; sheetMore = false
    try { await app.toggleReaction(m, emoji) } catch (x) { app.toast((x as Error).message) }
  }
  async function copy(m: Message) {
    closeAll()
    app.toast((await copyText(m.content)) ? 'Texte copié' : 'Copie impossible')
  }
  async function del(m: Message) {
    closeAll()
    try { await app.deleteMessage(m) } catch (x) { app.toast((x as Error).message) }
  }
  function openPicker(m: Message, e: MouseEvent) {
    if (picker?.m.id === m.id) { picker = null; return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const z = app.prefs.scale / 100
    const W = 8 * 38 + 18, H = (recents.length ? 2 : 1) * 24 + Math.ceil(EMOJIS.length / 8) * 38 + (recents.length ? 38 : 0) + 20
    const x = Math.min(Math.max(8, r.right - W), innerWidth - W - 8)
    const y = r.top - H - 6 > 8 ? r.top - H - 6 : Math.min(r.bottom + 6, innerHeight - H - 8)
    picker = { m, x: x / z, y: y / z }
  }
  const reactors = (rx: Reaction) => rx.user_ids.map(nameOf).join(', ')
  const iReacted = (rx: Reaction) => !!app.me && rx.user_ids.includes(app.me.id)

  async function jump(id: string) {
    const src = list ?? []
    const idx = src.findIndex((x) => x.id === id)
    if (idx < 0) { app.toast('Message d\'origine trop ancien (pas encore chargé)'); return }
    const need = src.length - idx
    if (need > shown) shown = need + 10
    await tick()
    const el = scroller?.querySelector(`[data-mid="${id}"]`)
    el?.scrollIntoView({ block: 'center', behavior: app.prefs.anim ? 'smooth' : 'auto' })
    flash = id
    setTimeout(() => { if (flash === id) flash = null }, 1600)
  }

  // --- tactile : appui long (~450 ms) → feuille d'actions
  let lp: { x: number; y: number; t: ReturnType<typeof setTimeout> } | null = null
  /** Le « clic » qui suit le relâchement d'un appui long ne doit rien déclencher (ni sous le doigt, ni dans la feuille). */
  function swallowNextClick() {
    const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); window.removeEventListener('click', stop, true) }
    window.addEventListener('click', stop, true)
    setTimeout(() => window.removeEventListener('click', stop, true), 800)
  }
  function pDown(e: PointerEvent, m: Message) {
    if (!touch || e.pointerType === 'mouse') return
    cancelLp()
    lp = { x: e.clientX, y: e.clientY, t: setTimeout(() => {
      lp = null
      swallowNextClick()
      try { navigator.vibrate?.(12) } catch { /* pas de vibreur */ }
      closeAll()
      sheet = m
    }, 450) }
  }
  function pMove(e: PointerEvent) { if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) cancelLp() }
  function cancelLp() { if (lp) { clearTimeout(lp.t); lp = null } }

  // PC : la barre d'actions part du coin de la bulle, vers l'espace libre ; s'il manque de place, elle reste sur la bulle.
  let flip = $state<string | null>(null)
  function measure(e: MouseEvent, id: string) {
    const row = e.currentTarget as HTMLElement
    const col = row.querySelector('.mcol')
    if (!col || touch) return
    const r = row.getBoundingClientRect(), c = col.getBoundingClientRect()
    const room = row.classList.contains('me') ? c.left - r.left : r.right - c.right
    flip = room < 150 ? id : null
  }

  function onWinKey(e: KeyboardEvent) {
    if (e.key !== 'Escape') return
    if (picker || sheet || confirmDel) { e.preventDefault(); closeAll() }
  }
</script>

<svelte:window onkeydown={onWinKey} />

{#snippet ico(name: string, size = 18)}
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if name === 'smile'}<circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />
    {:else if name === 'reply'}<path d="M10 8 5 12l5 4" /><path d="M5 12h9a5 5 0 0 1 5 5v1" />
    {:else if name === 'edit'}<path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" />
    {:else if name === 'trash'}<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
    {:else if name === 'copy'}<rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a1 1 0 0 1 1-1h9" />
    {:else if name === 'x'}<path d="M6 6l12 12M18 6 6 18" />
    {/if}
  </svg>
{/snippet}

{#snippet emojiGrid(m: Message, cls: string)}
  {#if recents.length}
    <div class="eh">Récents</div>
    <div class="eg {cls}">{#each recents as e (e)}<button type="button" class="eb" onclick={() => react(m, e)} aria-label="Réagir avec {e}">{e}</button>{/each}</div>
  {/if}
  <div class="eh">Emojis</div>
  <div class="eg {cls}">{#each EMOJIS as e (e)}<button type="button" class="eb" onclick={() => react(m, e)} aria-label="Réagir avec {e}">{e}</button>{/each}</div>
{/snippet}

<div bind:this={scroller} onscroll={onScroll} class="msgs" class:noava={!app.prefs.avatars} class:t={touch} aria-live="polite">
  {#if typers}<div style="font-size:13px;color:var(--muted)">{typers} <span class="dot">●</span><span class="dot" style="animation-delay:.2s">●</span><span class="dot" style="animation-delay:.4s">●</span></div>{/if}
  {#each rows as r (r.key)}
    {#if r.kind === 'day'}
      <div style="align-self:center;font-size:12px;color:var(--muted);padding:6px 12px;border-radius:999px;background:var(--surface2);margin:8px 0">{r.day}</div>
    {:else if r.m}
      {@const m = r.m}
      {@const who = nameOf(m.author_id)}
      {@const mine = isMine(m.author_id)}
      {@const ment = !mine && app.mentionsMe(m.content)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="row mrow" class:msg={r.live} class:me={mine} class:flash={flash === m.id} class:editing={editing?.id === m.id} class:hold={picker?.m.id === m.id || confirmDel === m.id} class:fl={flip === m.id} onmouseenter={(e) => measure(e, m.id)} data-mid={m.id} style="margin-top:{r.first ? 8 : 0}px">
        <span style="width:32px;flex-shrink:0;visibility:{r.first ? 'visible' : 'hidden'}"><Avatar name={who} seed={m.author_id} size={32} border={0} /></span>
        <div class="mcol">
          {#if m.reply_to}
            {@const rt = m.reply_to}
            <button type="button" class="rq" onclick={() => jump(rt.id)} title="Voir le message d'origine"><span aria-hidden="true">↪</span> <b>{nameOf(rt.author_id)}</b> <span class="rqt">{rt.content}{rt.content.length >= 120 ? '…' : ''}</span></button>
          {/if}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="bub" class:ment onpointerdown={(e) => pDown(e, m)} onpointermove={pMove} onpointerup={cancelLp} onpointercancel={cancelLp} onpointerleave={cancelLp} oncontextmenu={(e) => { if (touch) e.preventDefault() }}>{#if r.first}<b style="font-size:12px">{who}</b> <span style="font-size:12px;opacity:.85">{hhmm(m.id, m.created_at)}</span><br>{/if}{#each parts(m.content) as p, i (i)}{#if p.kind === 'link'}<a href={p.t} onclick={(e) => { e.preventDefault(); openLink(p.t) }} rel="noopener noreferrer" style="color:inherit;text-decoration:underline">{p.t}</a>{:else if p.kind === 'at'}<span class="at" class:self={p.self}>{p.t}</span>{:else}{p.t}{/if}{/each}{#if m.edited_at}<span class="edt" title="Modifié le {fullFmt.format(new Date(m.edited_at))}">(modifié)</span>{/if}
            {#if r.invite}
              <span style="display:flex;align-items:center;gap:10px;margin-top:8px;padding:10px;border-radius:12px;background:var(--bg);color:var(--text);white-space:normal">
                <span style="flex:1;min-width:0"><b style="display:block;font-size:13px">Invitation à un serveur</b><span style="font:12px 'JetBrains Mono',monospace;color:var(--muted)">{r.invite}</span></span>
                <button class="btn" onclick={() => join(r.invite!)} disabled={!!joining} style="height:38px;background:#23854f;color:#fff">{joining === r.invite ? '…' : 'Rejoindre'}</button>
              </span>
            {/if}
          </div>
          {#if m.reactions?.length}
            <div class="rxs">
              {#each m.reactions as rx (rx.emoji)}
                <button type="button" class="rx" class:on={iReacted(rx)} aria-pressed={iReacted(rx)} title={reactors(rx)} aria-label="{rx.emoji} {rx.user_ids.length} : {reactors(rx)}" onclick={() => react(m, rx.emoji)}><span class="rxe">{rx.emoji}</span><span>{rx.user_ids.length}</span></button>
              {/each}
              {#if !touch}<button type="button" class="rx add" title="Ajouter une réaction" aria-label="Ajouter une réaction" onclick={(e) => openPicker(m, e)}>{@render ico('smile', 15)}</button>{/if}
            </div>
          {/if}
          {#if !touch}
            <div class="mact" role="toolbar" aria-label="Actions du message">
              <button type="button" class="ab" title="Réagir" aria-label="Réagir" onclick={(e) => openPicker(m, e)}>{@render ico('smile')}</button>
              <button type="button" class="ab" title="Répondre" aria-label="Répondre" onclick={() => startReply(m)}>{@render ico('reply')}</button>
              {#if mine}<button type="button" class="ab" title="Modifier (↑ dans un champ vide)" aria-label="Modifier" onclick={() => startEdit(m)}>{@render ico('edit')}</button>{/if}
              <button type="button" class="ab" title="Copier le texte" aria-label="Copier le texte" onclick={() => copy(m)}>{@render ico('copy')}</button>
              {#if canDelete(m)}<button type="button" class="ab danger" title="Supprimer" aria-label="Supprimer" onclick={() => { picker = null; confirmDel = m.id }}>{@render ico('trash')}</button>{/if}
            </div>
          {/if}
          {#if confirmDel === m.id && !touch}
            <div class="cdel" role="alert">
              <span>Supprimer ce message pour tout le monde ?</span>
              <button type="button" class="cbtn danger" onclick={() => del(m)}>Supprimer</button>
              <button type="button" class="cbtn" onclick={() => (confirmDel = null)}>Annuler</button>
            </div>
          {/if}
        </div>
      </div>
    {/if}
  {:else}
    <p style="margin:auto;color:var(--muted);font-size:14px;text-align:center;padding:0 12px">{list ? empty : 'Chargement…'}</p>
  {/each}
</div>
<form onsubmit={submit} class="composer" style="display:flex;gap:8px;padding:10px;border-top:1px solid var(--border);flex-wrap:wrap;align-items:flex-end;position:relative">
  {#if atList.length}
    <div class="atl" role="listbox" aria-label="Mentionner quelqu'un">
      {#each atList as u, i (u.id)}
        <button type="button" role="option" aria-selected={i === atIdx} class="ati" class:on={i === atIdx} onmousedown={(e) => e.preventDefault()} onclick={() => pickMention(u)}>
          <Avatar name={u.display_name} seed={u.id} size={24} border={0} /><b>{u.display_name}</b><span>@{u.username}</span>
        </button>
      {/each}
    </div>
  {/if}
  {#if editing}
    <div class="ctx">
      <span class="ctxl">{@render ico('edit', 15)}</span>
      <span class="ctxt"><b>Modification du message</b>{#if !touch} <span class="hint">· Échap pour annuler · Entrée pour enregistrer</span>{/if}</span>
      <button type="button" class="ctxx" onclick={cancelEdit} aria-label="Annuler la modification" title="Annuler">{@render ico('x', 16)}</button>
    </div>
  {:else if replyTo}
    {@const rt = replyTo}
    <div class="ctx">
      <span class="ctxl">{@render ico('reply', 15)}</span>
      <button type="button" class="ctxt ctxb" onclick={() => jump(rt.id)}>En réponse à <b>{nameOf(rt.author_id)}</b> <span class="hint">{rt.content.slice(0, 80)}</span></button>
      <button type="button" class="ctxx" onclick={() => (replyTo = null)} aria-label="Ne plus répondre" title="Annuler la réponse">{@render ico('x', 16)}</button>
    </div>
  {/if}
  <label for="fz-msg" class="sr">{editing ? 'Modifier le message' : 'Message'}</label>
  <textarea bind:this={ta} id="fz-msg" {value} onkeydown={onKey} oninput={onInput} onclick={detectAt} onblur={() => setTimeout(() => (atQuery = null), 150)} rows="1" maxlength="4000" {placeholder} autocomplete="off" enterkeyhint={touch ? 'enter' : 'send'} style="flex:1;min-width:0;min-height:44px;max-height:140px;border-radius:12px;border:1px solid {editing ? 'var(--accent)' : 'var(--field)'};background:var(--bg);color:var(--text);padding:11px 14px;font:15px Inter,sans-serif;resize:none;field-sizing:content"></textarea>
  <button class="btn" type="submit" disabled={sending || !value.trim()} style="background:var(--accent);color:var(--on-accent);opacity:{sending || !value.trim() ? 0.55 : 1}">{editing ? 'Enregistrer' : 'Envoyer'}</button>
  {#if err}<p role="alert" style="flex-basis:100%;margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
</form>

{#if picker}
  {@const pm = picker.m}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="scrim clear" role="presentation" onclick={() => (picker = null)}></div>
  <div class="epick" role="dialog" aria-label="Choisir une réaction" style="left:{picker.x}px;top:{picker.y}px">
    {@render emojiGrid(pm, '')}
  </div>
{/if}

{#if sheet}
  {@const sm = sheet}
  {@const smMine = isMine(sm.author_id)}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="scrim" role="presentation" onclick={closeAll}></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Actions du message">
    <div class="grab" aria-hidden="true"></div>
    <p class="sprev"><b>{nameOf(sm.author_id)}</b> {sm.content.slice(0, 90)}{sm.content.length > 90 ? '…' : ''}</p>
    {#if confirmDel === sm.id}
      <p style="margin:4px 4px 10px;font-size:15px">Supprimer ce message ? Il disparaîtra pour tout le monde.</p>
      <button type="button" class="sact danger" onclick={() => del(sm)}>{@render ico('trash', 20)} Supprimer</button>
      <button type="button" class="sact" onclick={() => (confirmDel = null)}>Annuler</button>
    {:else}
      <div class="squick">
        {#each quick as e (e)}<button type="button" class="qe" class:on={!!sm.reactions?.some((rx) => rx.emoji === e && iReacted(rx))} onclick={() => react(sm, e)} aria-label="Réagir avec {e}">{e}</button>{/each}
        <button type="button" class="qe more" class:on={sheetMore} onclick={() => (sheetMore = !sheetMore)} aria-expanded={sheetMore} aria-label="Plus d'emojis">{@render ico('smile', 22)}</button>
      </div>
      {#if sheetMore}<div class="sgrid">{@render emojiGrid(sm, 'big')}</div>{/if}
      <button type="button" class="sact" onclick={() => startReply(sm)}>{@render ico('reply', 20)} Répondre</button>
      {#if smMine}<button type="button" class="sact" onclick={() => startEdit(sm)}>{@render ico('edit', 20)} Modifier</button>{/if}
      <button type="button" class="sact" onclick={() => copy(sm)}>{@render ico('copy', 20)} Copier le texte</button>
      {#if canDelete(sm)}<button type="button" class="sact danger" onclick={() => (confirmDel = sm.id)}>{@render ico('trash', 20)} Supprimer</button>{/if}
    {/if}
  </div>
{/if}

<style>
  .mrow { display: flex; gap: 10px; align-items: flex-end; position: relative }
  .mcol { position: relative; max-width: 78%; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 3px }
  .me .mcol { align-items: flex-end }
  .bub { border-radius: 16px; padding: 9px 13px; font-size: 14px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; max-width: 100%; transition: box-shadow calc(.3s * var(--spd)) var(--ease), border-color .2s }
  .bub.ment { border-color: var(--accent); box-shadow: inset 3px 0 0 var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--surface2)) }
  .flash .bub, .editing .bub { box-shadow: 0 0 0 2px var(--accent), 0 0 18px color-mix(in srgb, var(--accent) 45%, transparent) }
  .me.flash .bub, .me.editing .bub { box-shadow: 0 0 0 2px var(--text) }
  .at { font-weight: 700; color: var(--accent) }
  .at.self { background: color-mix(in srgb, var(--accent) 22%, transparent); border-radius: 5px; padding: 0 3px }
  .me .at { color: inherit; text-decoration: underline }
  .edt { font-size: 11px; opacity: .7; white-space: nowrap; margin-left: 5px }
  .t .bub { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none }

  /* citation au-dessus de la bulle */
  .rq { display: flex; align-items: baseline; gap: 4px; max-width: 100%; border: 0; border-left: 2px solid var(--accent); border-radius: 4px; background: transparent; color: var(--muted); font: 12px Inter, sans-serif; padding: 2px 8px; cursor: pointer; text-align: left; min-width: 0; transition: color .2s, background .2s }
  .rq:hover { color: var(--text); background: var(--surface2) }
  .rq b { color: var(--text); font-weight: 600; flex-shrink: 0 }
  .rqt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0 }
  .me .rq { border-left: 0; border-right: 2px solid var(--accent); text-align: right }

  /* réactions */
  .rxs { display: flex; flex-wrap: wrap; gap: 4px }
  .me .rxs { justify-content: flex-end }
  .rx { position: relative; height: 28px; min-width: 40px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface2); color: var(--text); font: 600 12px Inter, sans-serif; display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer; transition: transform calc(.18s * var(--spd)) var(--ease), border-color .2s, background .2s }
  .rx:hover { border-color: var(--accent); transform: translateY(-1px) }
  .rx:active { transform: scale(.92) }
  .rx.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 22%, var(--surface2)) }
  .rxe { font-size: 15px; line-height: 1 }
  .rx.add { color: var(--muted); min-width: 34px; opacity: 0; transition: opacity .2s }
  .mrow:hover .rx.add, .rx.add:focus-visible { opacity: 1 }
  .me .rx.add { order: -1 }
  .t .rx { height: 34px; min-width: 48px; font-size: 13px }
  .t .rx::before { content: ""; position: absolute; inset: -5px -2px }

  /* barre d'actions au survol (PC) */
  .mact { position: absolute; top: -16px; left: calc(100% - 28px); z-index: 3; display: flex; gap: 2px; padding: 3px; border-radius: 12px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 8px 22px rgba(0, 0, 0, .35); opacity: 0; pointer-events: none; transform: translateY(4px); transition: opacity calc(.15s * var(--spd)), transform calc(.2s * var(--spd)) var(--ease) }
  .me .mact { left: auto; right: calc(100% - 28px) }
  .fl .mact { left: auto; right: -6px }
  .me.fl .mact { right: auto; left: -6px }
  .mrow:hover .mact, .mrow:focus-within .mact, .hold .mact { opacity: 1; pointer-events: auto; transform: none }
  .ab { width: 32px; height: 30px; border: 0; border-radius: 9px; background: transparent; color: var(--muted); display: grid; place-items: center; cursor: pointer; transition: background .15s, color .15s, transform calc(.15s * var(--spd)) var(--ease) }
  .ab:hover { background: var(--surface2); color: var(--text); transform: translateY(-1px) }
  .ab.danger:hover { color: var(--danger) }
  .cdel { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 12px; background: var(--surface); border: 1px solid var(--danger); font-size: 13px; animation: up calc(.25s * var(--spd)) var(--ease) both }
  .cbtn { height: 30px; padding: 0 12px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface2); color: var(--text); font: 600 13px Inter, sans-serif; cursor: pointer }
  .cbtn.danger { background: var(--danger); border-color: var(--danger); color: #1a0b0b }

  /* bandeau réponse / modification au-dessus du champ */
  .ctx { flex-basis: 100%; display: flex; align-items: center; gap: 8px; min-width: 0; padding: 4px 4px 4px 10px; border-radius: 10px; background: var(--surface2); border-left: 3px solid var(--accent); font-size: 13px; animation: up calc(.25s * var(--spd)) var(--ease) both }
  .ctxl { color: var(--accent); display: grid }
  .ctxt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text) }
  .ctxb { border: 0; background: transparent; padding: 0; text-align: left; font: 13px Inter, sans-serif; cursor: pointer }
  .hint { color: var(--muted) }
  .ctxx { width: 36px; height: 36px; flex-shrink: 0; border: 0; border-radius: 10px; background: transparent; color: var(--muted); display: grid; place-items: center; cursor: pointer }
  .ctxx:hover { background: var(--surface); color: var(--text) }
  .t .ctxx { width: 44px; height: 44px }

  /* liste des mentions */
  .atl { position: absolute; left: 10px; right: 10px; bottom: calc(100% + 4px); z-index: 5; display: flex; flex-direction: column; padding: 4px; border-radius: 12px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 -10px 30px rgba(0, 0, 0, .35); animation: up calc(.2s * var(--spd)) var(--ease) both }
  .ati { display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 10px; border: 0; border-radius: 9px; background: transparent; color: var(--text); font: 14px Inter, sans-serif; cursor: pointer; text-align: left }
  .ati span { color: var(--muted); font-size: 12px }
  .ati.on, .ati:hover { background: var(--surface2) }
  .t .ati { height: 44px }

  /* sélecteur d'emojis */
  .scrim { position: fixed; inset: 0; z-index: 48; background: rgba(0, 0, 0, .45); animation: fade calc(.2s * var(--spd)) both }
  .scrim.clear { background: transparent }
  .epick { position: fixed; z-index: 49; width: 322px; padding: 8px; border-radius: 14px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 18px 40px rgba(0, 0, 0, .45); animation: up calc(.22s * var(--spd)) var(--ease) both }
  .eh { font: 600 11px Inter, sans-serif; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; margin: 4px 4px 2px }
  .eg { display: grid; grid-template-columns: repeat(8, 1fr); gap: 2px }
  .eb { height: 36px; min-width: 0; padding: 0; border: 0; border-radius: 9px; background: transparent; font-size: 21px; line-height: 1; cursor: pointer; transition: transform calc(.15s * var(--spd)) var(--ease), background .15s }
  .eb:hover { background: var(--surface2); transform: scale(1.18) }
  .eg.big .eb { height: 44px; font-size: 24px }

  /* feuille d'actions (tactile) */
  .sheet { position: fixed; left: 0; right: 0; bottom: 0; z-index: 49; max-height: 82%; overflow: auto; display: flex; flex-direction: column; gap: 4px; padding: 8px 12px calc(12px + env(safe-area-inset-bottom)); border-radius: 20px 20px 0 0; background: var(--surface); border-top: 1px solid var(--border); box-shadow: 0 -18px 40px rgba(0, 0, 0, .45); animation: sheetUp calc(.32s * var(--spd)) var(--ease) both }
  .grab { width: 40px; height: 4px; border-radius: 2px; background: var(--border); align-self: center; margin-bottom: 6px }
  .sprev { margin: 0 4px 6px; font-size: 13px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .sprev b { color: var(--text) }
  .squick { display: flex; justify-content: space-between; gap: 4px; padding: 4px 0 8px }
  .qe { width: 46px; height: 46px; border-radius: 50%; border: 1px solid transparent; background: var(--surface2); font-size: 24px; line-height: 1; display: grid; place-items: center; cursor: pointer; color: var(--muted); transition: transform calc(.15s * var(--spd)) var(--ease) }
  .qe:active { transform: scale(.88) }
  .qe.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 22%, var(--surface2)) }
  .sgrid { padding-bottom: 6px }
  .sact { display: flex; align-items: center; gap: 14px; min-height: 52px; padding: 0 14px; border: 0; border-radius: 14px; background: transparent; color: var(--text); font: 600 16px Inter, sans-serif; cursor: pointer; text-align: left }
  .sact:active { background: var(--surface2) }
  .sact.danger { color: var(--danger) }
  @keyframes sheetUp { from { transform: translateY(100%) } to { transform: none } }
  @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
</style>
