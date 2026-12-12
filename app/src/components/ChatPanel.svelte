<script lang="ts">
  import Skeleton from './Skeleton.svelte'
  // Liste des messages + champ de saisie, pour une discussion privée comme pour un salon de serveur.
  // Chat riche : réponses, modification, suppression, réactions emoji, mentions @pseudo, copie.
  // PC : barre d'actions au survol ; tactile : appui long → feuille d'actions en bas de l'écran.
  // Perf : chaque ligne est un MessageRow qui garde ses calculs ; la liste ne garde que ~80 lignes
  // quand on est en bas, et n'en ajoute qu'en remontant.
  import { app, touch } from '../lib/store.svelte'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import MessageRow, { type RowCtx } from './MessageRow.svelte'
  import { fmtDay } from '../lib/util'
  import { onDestroy, tick, untrack } from 'svelte'
  import { copyText } from '../lib/notify'
  import { EMOJIS, pushRecent, quickEmojis, recentEmojis } from '../lib/rich'
  import { layer, plural, takeUnread } from '../lib/ui-helpers.svelte'
  import type { Attachment, Gif, Message, User } from '../lib/api'
  import { MAX_BYTES, MAX_FILES, fmtSize, kindOf, prepare, seedUnfurl, type Kind, type MediaItem } from '../lib/media'
  import Lightbox from './Lightbox.svelte'
  import GifPicker from './GifPicker.svelte'
  import { P, timedOut } from '../lib/perms'

  let { convId, placeholder = 'Écris un message…', empty = 'Aucun message. Lance la discussion !' }: { convId: string; placeholder?: string; empty?: string } = $props()

  /** Lignes gardées quand on est en bas de la discussion. */
  const WINDOW = 80
  let err = $state('')
  let sending = $state(false)
  let scroller = $state<HTMLDivElement>()
  let ta = $state<HTMLTextAreaElement>()
  let lastTyping = 0
  let loadingOlder = false
  let noMore = $state<Record<string, boolean>>({})
  /** Nombre de messages affichés (les plus récents). On en ajoute en remontant, on revient à WINDOW en bas. */
  let shown = $state(WINDOW)
  let joining = $state('')

  // --- chat riche
  let replyTo = $state<Message | null>(null)
  let editing = $state<Message | null>(null)
  let editText = $state('')
  let confirmDel = $state<string | null>(null)
  let picker = $state<{ m: Message; x: number; y: number; from: HTMLElement | null } | null>(null)
  let sheet = $state<Message | null>(null)
  let sheetMore = $state(false)
  let flash = $state<string | null>(null)
  let recents = $state(recentEmojis())
  let quick = $state(quickEmojis(6))
  // Mentions : liste filtrée en tapant @
  let atQuery = $state<string | null>(null)
  let atIdx = $state(0)
  /** Sélecteur d'emojis du champ de saisie (insère dans le texte). */
  let emoOpen = $state(false)
  let emoBtn = $state<HTMLButtonElement>()
  // Position dans la liste, non-lus
  let atBottom = $state(true)
  let farUp = $state(false)
  let newWhileUp = $state(0)
  let newFrom = $state<string | null>(null)
  let pendingNew = $state(0)
  let announce = $state('')
  let roving = $state<string | null>(null)
  let lastId = ''

  // --- médias : fichiers en attente (par discussion), glisser-déposer, GIF, visionneuse
  type Pending = {
    key: string; file: File; name: string; size: number; kind: Kind; preview: string
    progress: number; state: 'prep' | 'up' | 'done' | 'err'; err: string; ctrl: AbortController; job: Promise<Attachment | null>
  }
  let pendingBy = $state<Record<string, Pending[]>>({})
  const pending = $derived(pendingBy[convId] ?? [])
  let fileIn = $state<HTMLInputElement>()
  let gifBtn = $state<HTMLButtonElement>()
  let gifOpen = $state(false)
  let dragDepth = $state(0)
  let lightbox = $state<{ items: MediaItem[]; i: number } | null>(null)
  const sendLabel = $derived(editing ? 'Enregistrer' : sending && pending.length ? 'Envoi…' : 'Envoyer')

  const list = $derived(app.msgs[convId])
  const typers = $derived.by(() => {
    const t = app.typing[convId]
    if (!t || !app.prefs.typing) return ''
    const names = Object.keys(t).filter((id) => id !== app.me?.id && !app.blockedIds.has(id)).map((id) => app.nameIn(gid, id))
    if (!names.length) return ''
    return names.length === 1 ? `${names[0]} écrit` : names.length === 2 ? `${names[0]} et ${names[1]} écrivent` : 'Plusieurs personnes écrivent'
  })
  const draft = $derived(app.drafts[convId] ?? '')
  const value = $derived(editing ? editText : draft)

  // Changement de discussion : tout ce qui concerne l'ancienne est oublié, et on note ses non-lus d'avant l'ouverture.
  $effect.pre(() => {
    const id = convId
    untrack(() => {
      shown = WINDOW; err = ''; replyTo = null; editing = null; confirmDel = null; picker = null; sheet = null; atQuery = null
      atBottom = true; farUp = false; newWhileUp = 0; announce = ''; roving = null; lastId = ''
      newFrom = null; pendingNew = takeUnread(id)
      gifOpen = false; lightbox = null; dragDepth = 0
    })
  })
  // Le message cité ou en cours de modification a été supprimé (par quelqu'un d'autre) : on oublie.
  $effect(() => {
    const ids = new Set((list ?? []).map((m) => m.id))
    untrack(() => {
      if (replyTo && !ids.has(replyTo.id)) replyTo = null
      if (editing && !ids.has(editing.id)) { editing = null; editText = '' }
      if (sheet && !ids.has(sheet.id)) sheet = null
    })
  })

  /** Salon de serveur : le serveur et le salon, pour les droits et la liste des membres. */
  const cctx = $derived(app.chanCtx(convId))
  const guild = $derived(cctx?.g)
  const gid = $derived(guild?.id ?? null)
  const canModerate = $derived(!!guild && app.convCan(convId, P.MANAGE_MESSAGES))
  const canPin = $derived(!guild || canModerate)
  const canSend = $derived(app.convCan(convId, P.SEND))
  const canAttach = $derived(app.convCan(convId, P.ATTACH))
  const canReact = $derived(app.convCan(convId, P.REACT))
  const isTimedOut = $derived(!!guild && timedOut(guild.timeout_until, app.now) && !app.convCan(convId, P.ADMIN))
  // Mode lent : compte à rebours après chaque envoi (sauf pour ceux qui gèrent les messages ou les salons).
  const slowSecs = $derived(guild && cctx && !app.convCan(convId, P.MANAGE_MESSAGES) && !app.convCan(convId, P.MANAGE_CHANNELS) ? cctx.c.slowmode_secs ?? 0 : 0)
  let nowT = $state(Date.now())
  $effect(() => {
    if (!slowSecs || !app.lastSent[convId]) return
    nowT = Date.now()
    const t = setInterval(() => (nowT = Date.now()), 500)
    return () => clearInterval(t)
  })
  const slowWait = $derived(slowSecs ? Math.max(0, Math.ceil(((app.lastSent[convId] ?? 0) + slowSecs * 1000 - nowT) / 1000)) : 0)
  /** Discussion à deux avec quelqu'un que j'ai bloqué : on ne peut plus s'écrire. */
  const dmBlocked = $derived.by(() => {
    if (guild) return null
    const c = app.convs.find((x) => x.id === convId)
    if (!c || c.is_group) return null
    const other = c.members.find((u) => u.id !== app.me?.id)
    return other && app.blockedIds.has(other.id) ? other : null
  })
  const isMine = (id: string) => id === app.me?.id
  const canDelete = (m: Message) => isMine(m.author_id) || canModerate
  const nameOf = (id: string) => app.nameIn(gid, id)

  // --- non-lus : séparateur « Nouveaux messages » au premier non-lu
  /** Non-lus de cette discussion pendant qu'elle est affichée (fenêtre cachée, téléphone verrouillé…). */
  const liveUnread = $derived(app.convs.find((c) => c.id === convId)?.unread ?? guild?.channels.find((c) => c.conversation_id === convId)?.unread ?? 0)
  $effect(() => {
    const u = liveUnread
    if (u > 0) untrack(() => { pendingNew = Math.max(pendingNew, u); takeUnread(convId) })
  })
  $effect(() => {
    const l = list, n = pendingNew
    if (!l?.length || !n) return
    untrack(() => {
      let k = 0, idx = -1
      for (let i = l.length - 1; i >= 0 && k < n; i--) if (!isMine(l[i].author_id)) { idx = i; k++ }
      pendingNew = 0
      if (idx < 0) return
      newFrom = l[idx].id
      const need = l.length - idx
      if (need > shown) shown = need + 10
      // Le séparateur est plus haut que l'écran : on y va (comme Discord).
      tick().then(() => {
        const el = scroller?.querySelector('.newdiv'), box = scroller?.getBoundingClientRect()
        if (el && box && el.getBoundingClientRect().top < box.top) el.scrollIntoView({ block: 'start' })
      })
    })
  })

  // --- nouveaux messages : annonce pour les lecteurs d'écran, compteur quand on a remonté
  $effect(() => {
    const last = list?.[list.length - 1]
    if (!last) return
    const id = last.id
    untrack(() => {
      if (lastId && id !== lastId && app.live.has(id) && !isMine(last.author_id)) {
        if (!atBottom) newWhileUp++
        announce = `${nameOf(last.author_id)} : ${last.content.slice(0, 200) || 'a envoyé un fichier'}`
      }
      lastId = id
    })
  })

  // --- lignes affichées : les plus récentes, en ordre inverse (la liste défile depuis le bas)
  const view = $derived.by(() => {
    const src = list ?? []
    const msgs: Message[] = []
    const meta = new Map<string, { first: boolean; day: string }>()
    let prevDay = ''
    let prevAuthor = ''
    let prevTime = 0
    for (let i = Math.max(0, src.length - shown); i < src.length; i++) {
      const m = src[i]
      const at = m.created_at
      const t = Date.parse(at)
      const d = at.slice(0, 10)
      let day = ''
      if (d !== prevDay) { day = fmtDay(at); prevDay = d; prevAuthor = '' }
      // Une réponse rouvre toujours un bloc (avec nom et heure) : la citation s'affiche au-dessus.
      meta.set(m.id, { first: !app.prefs.group || m.author_id !== prevAuthor || t - prevTime > 5 * 60_000 || !!m.reply_to, day })
      prevAuthor = m.author_id; prevTime = t
      msgs.push(m)
    }
    return { msgs: msgs.reverse(), meta }
  })

  // --- mentions
  const candidates = $derived.by((): User[] => {
    const c = app.convs.find((x) => x.id === convId)
    if (c) return c.members
    if (!guild) return []
    const ms = (app.guildMembers[guild.id] ?? []).map((m) => (m.nick ? { ...m.user, display_name: m.nick } : m.user))
    // Serveur : @everyone, @here et les rôles mentionnables (tous les rôles si on peut mentionner tout le monde).
    const all = app.convCan(convId, P.MENTION_EVERYONE)
    const special: User[] = all ? [{ id: '@everyone', username: 'everyone', display_name: 'Tout le monde' }, { id: '@here', username: 'here', display_name: 'Les gens en ligne' }] : []
    for (const r of guild.roles ?? []) if (all || r.mentionable) special.push({ id: 'role:' + r.id, username: r.name, display_name: 'Rôle ' + r.name, accent: r.color })
    return [...ms, ...special]
  })
  // Clé texte stable : la liste des pseudos ne change presque jamais, alors que `app.people` est recalculé à chaque message.
  const knownKey = $derived([...new Set([...Object.values(app.people), ...candidates.filter((u) => !u.id.startsWith('role:'))].map((u) => u.username))].sort().join('\n'))
  const known = $derived(new Set(knownKey.split('\n')))
  const atList = $derived.by(() => {
    if (atQuery === null) return []
    const q = atQuery.toLowerCase()
    return candidates
      .filter((u) => u.id !== app.me?.id && (u.username.toLowerCase().startsWith(q) || u.display_name.toLowerCase().startsWith(q)))
      .slice(0, 6)
  })
  function ensureMembers() {
    const g = guild?.id
    if (g && !app.guildMembers[g]) app.loadMembers(g)
  }
  // Noms (surnoms, couleurs) des auteurs : on charge les membres du serveur dès l'ouverture d'un salon.
  $effect(() => { if (gid) untrack(() => ensureMembers()) })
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

  // --- fichiers joints : préparés (photos compressées) et envoyés dès qu'on les ajoute
  async function run(p: Pending): Promise<Attachment | null> {
    try {
      const r = await prepare(p.file)
      if (p.ctrl.signal.aborted) return null
      if (r.blob.size > MAX_BYTES) throw new Error(`Trop gros : ${fmtSize(r.blob.size)} (50 Mo max)`)
      p.size = r.blob.size; p.state = 'up'
      const a = await app.upload(r.blob, r.name, { width: r.width, height: r.height, signal: p.ctrl.signal, onProgress: (f) => (p.progress = f) })
      p.state = 'done'; p.progress = 1
      return a
    } catch (x) {
      if (!p.ctrl.signal.aborted) { p.state = 'err'; p.err = (x as Error).message }
      return null
    }
  }
  function start(p: Pending) {
    p.state = 'prep'; p.progress = 0; p.err = ''; p.ctrl = new AbortController()
    p.job = run(p)
  }
  function addFiles(list: FileList | File[] | null | undefined) {
    const files = [...(list ?? [])]
    if (!files.length) return
    if (editing) { app.toast('Termine d\'abord la modification du message'); return }
    if (!canAttach || !canSend) { app.toast(canSend ? 'Tu ne peux pas joindre de fichiers dans ce salon' : 'Tu ne peux pas écrire ici'); return }
    if (!pendingBy[convId]) pendingBy[convId] = []
    const arr = pendingBy[convId] // le proxy réactif (pas le tableau brut)
    const room = MAX_FILES - arr.length
    if (room <= 0) { app.toast(`${MAX_FILES} fichiers maximum par message`); return }
    if (files.length > room) app.toast(`${MAX_FILES} fichiers maximum : ${files.length - room} laissé${files.length - room > 1 ? 's' : ''} de côté`)
    for (const f of files.slice(0, room)) {
      const kind = kindOf(f.type)
      arr.push({
        key: Math.random().toString(36).slice(2), file: f, name: f.name || 'image.png', size: f.size, kind,
        preview: kind === 'image' || kind === 'video' ? URL.createObjectURL(f) : '',
        progress: 0, state: 'prep', err: '', ctrl: new AbortController(), job: Promise.resolve(null),
      })
      start(arr[arr.length - 1])
    }
    err = ''
    ta?.focus()
  }
  function unpend(p: Pending) {
    p.ctrl.abort()
    if (p.preview) URL.revokeObjectURL(p.preview)
    const arr = pendingBy[convId]
    if (arr) pendingBy[convId] = arr.filter((x) => x.key !== p.key)
    ta?.focus()
  }
  function onPaste(e: ClipboardEvent) {
    const files = e.clipboardData?.files
    if (!files?.length || editing) return
    e.preventDefault()
    addFiles(files)
  }
  // Glisser-déposer n'importe où dans la fenêtre (le cadre s'affiche sur la discussion).
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
  function dEnter(e: DragEvent) { if (hasFiles(e)) { e.preventDefault(); dragDepth++ } }
  function dOver(e: DragEvent) { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = 'copy' } }
  function dLeave(e: DragEvent) { if (hasFiles(e)) dragDepth = Math.max(0, dragDepth - 1) }
  function dDrop(e: DragEvent) {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth = 0
    addFiles(e.dataTransfer?.files)
  }
  async function sendGif(g: Gif) {
    gifOpen = false
    const conv = convId
    const url = /^https?:/i.test(g.full) ? g.full : app.mediaBase + g.full
    // L'aperçu est connu d'avance : le GIF s'affiche tout de suite, à la bonne taille.
    seedUnfurl({ url, kind: 'image', image: url, title: g.title, width: g.width, height: g.height })
    if (slowWait > 0) { app.toast(`Mode lent : encore ${slowWait} s`); return }
    try {
      await app.send(url, conv, replyTo?.id)
      replyTo = null; newFrom = null
      await tick()
      toPresent()
    } catch (x) { app.toast((x as Error).message) }
  }
  // Discussion quittée pour de bon : on arrête les envois en cours et on libère les aperçus.
  onDestroy(() => { for (const l of Object.values(pendingBy)) for (const p of l) { p.ctrl.abort(); if (p.preview) URL.revokeObjectURL(p.preview) } })
  /** Une image finit de charger alors qu'on est en bas : on y reste. */
  function stick() { if (atBottom && scroller && scroller.scrollTop !== 0) scroller.scrollTop = 0 }
  function setValue(v: string) { if (editing) editText = v; else setDraft(v) }

  async function submit(e: Event) {
    e.preventDefault()
    if (sending) return
    if (editing) return saveEdit()
    if (slowWait > 0) { err = `Mode lent : encore ${slowWait} s avant ton prochain message.`; return }
    const text = draft.trim()
    const conv = convId
    const files = pending.slice()
    if (!text && !files.length) return
    if (files.some((p) => p.state === 'err')) { err = 'Un fichier n\'est pas parti : réessaie-le ou retire-le.'; return }
    sending = true; err = ''
    try {
      if (files.length) {
        // On attend la fin des envois en cours, puis texte + fichiers partent ensemble.
        const atts = await Promise.all(files.map((p) => p.job))
        if (atts.some((a) => !a)) { err = 'Un fichier n\'est pas parti : réessaie-le ou retire-le.'; return }
        await app.sendWithFiles(text, conv, replyTo?.id, atts.map((a) => a!.id))
        for (const p of files) if (p.preview) URL.revokeObjectURL(p.preview)
        pendingBy[conv] = (pendingBy[conv] ?? []).filter((p) => !files.some((f) => f.key === p.key))
      } else await app.send(text, conv, replyTo?.id)
      app.drafts[conv] = ''
      replyTo = null
      newFrom = null
      await tick()
      toPresent()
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
      const l = list ?? []
      for (let i = l.length - 1; i >= 0; i--) if (isMine(l[i].author_id)) { e.preventDefault(); startEdit(l[i]); break }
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

  // --- défilement. La liste est en `column-reverse` : scrollTop vaut 0 en bas et devient négatif en remontant.
  async function onScroll() {
    if (!scroller) return
    const up = -scroller.scrollTop
    const bottom = up < 40
    if (bottom !== atBottom) atBottom = bottom
    const far = up > scroller.clientHeight * 1.5
    if (far !== farUp) farUp = far
    if (bottom) {
      newWhileUp = 0
      // Revenu en bas : on rend les lignes du haut (ce qu'on ne voit plus ne coûte plus rien).
      if (shown > WINDOW && !loadingOlder && !(newFrom && needFor(newFrom) > WINDOW)) shown = WINDOW
      return
    }
    if (loadingOlder || scroller.scrollHeight - up - scroller.clientHeight >= 120) return
    const total = list?.length ?? 0
    if (shown < total) { shown = Math.min(total, shown + 80); return }
    if (noMore[convId]) return
    loadingOlder = true
    const id = convId
    try { if (await app.loadOlder(id)) shown += 50; else noMore[id] = true } catch { /* réessai au prochain scroll */ } finally { loadingOlder = false }
  }
  /** Lignes à afficher pour voir ce message. */
  function needFor(id: string) {
    const src = list ?? []
    const i = src.findIndex((x) => x.id === id)
    return i < 0 ? 0 : src.length - i
  }
  /** Bouton « Sauter au plus récent » (et après un envoi). */
  async function toPresent() {
    newWhileUp = 0
    if (!scroller) return
    // Très loin : on saute d'un coup (un défilement doux sur 600 messages paraît bloqué).
    if (-scroller.scrollTop > scroller.clientHeight * 4) {
      shown = WINDOW
      await tick()
      scroller.scrollTop = 0
    } else scroller.scrollTo({ top: 0, behavior: app.prefs.anim ? 'smooth' : 'auto' })
  }
  /** Clavier : ↑ ↓ passent d'un message à l'autre, Début / Fin vont au plus ancien chargé / au plus récent. */
  function onListKey(e: KeyboardEvent) {
    const row = e.target as HTMLElement
    if (!row.classList?.contains('mrow') || !scroller) return
    const rows = [...scroller.querySelectorAll<HTMLElement>('.mrow')]
    const i = rows.indexOf(row)
    // L'ordre du DOM est inversé : le suivant dans le DOM est le message plus ancien.
    const to = e.key === 'ArrowUp' ? rows[i + 1] : e.key === 'ArrowDown' ? rows[i - 1] : e.key === 'Home' ? rows[rows.length - 1] : e.key === 'End' ? rows[0] : undefined
    if (!to) return
    e.preventDefault()
    to.focus({ preventScroll: true })
    to.scrollIntoView({ block: 'nearest' })
  }

  async function join(code: string) {
    joining = code; err = ''
    try { await app.joinGuild(code) } catch (x) { err = (x as Error).message } finally { joining = '' }
  }

  // --- actions
  function closeAll() { picker = null; sheet = null; sheetMore = false; confirmDel = null }
  async function react(m: Message, emoji: string) {
    pushRecent(emoji)
    recents = recentEmojis(); quick = quickEmojis(6)
    picker = null; sheet = null; sheetMore = false
    try { await app.toggleReaction(m, emoji) } catch (x) { app.toast((x as Error).message) }
  }
  async function pin(m: Message) {
    closeAll()
    try { await app.pinMessage(m, !m.pinned); app.toast(m.pinned ? 'Message désépinglé' : 'Message épinglé') } catch (x) { app.toast((x as Error).message) }
  }
  /** Emoji choisi dans le sélecteur du champ : inséré au curseur. */
  async function insertEmoji(e: string) {
    if (!ta) return
    pushRecent(e)
    recents = recentEmojis()
    const a = ta.selectionStart ?? value.length, b = ta.selectionEnd ?? a
    const next = value.slice(0, a) + e + value.slice(b)
    setValue(next)
    await tick()
    ta.focus()
    ta.setSelectionRange(a + e.length, a + e.length)
  }
  /** Emojis des serveurs (utilisables partout), groupés par serveur. */
  const serverEmojis = $derived(app.guilds.filter((g) => g.emojis?.length).map((g) => ({ g, list: g.emojis! })))
  const emoTag = (e: { name: string; id: string }) => `<:${e.name}:${e.id}>`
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
    const from = e.currentTarget as HTMLElement
    const r = from.getBoundingClientRect()
    const z = app.prefs.scale / 100
    const W = 8 * 38 + 18, H = Math.min(380, (recents.length ? 2 : 1) * 24 + Math.ceil(EMOJIS.length / 8) * 38 + (recents.length ? 38 : 0) + 20 + serverEmojis.reduce((n, s) => n + 24 + Math.ceil(s.list.length / 8) * 38, 0))
    const x = Math.min(Math.max(8, r.right - W), innerWidth - W - 8)
    const y = r.top - H - 6 > 8 ? r.top - H - 6 : Math.min(r.bottom + 6, innerHeight - H - 8)
    confirmDel = null
    picker = { m, x: x / z, y: y / z, from }
  }
  const iReacted = (emoji: string, m: Message) => !!app.me && !!m.reactions?.some((rx) => rx.emoji === emoji && rx.user_ids.includes(app.me!.id))

  // Saut vers un message trouvé par la recherche : on recharge l'historique jusqu'à lui si besoin.
  $effect(() => {
    const r = app.jumpReq
    if (!r || r.conv !== convId || !app.msgs[convId]) return
    app.jumpReq = null
    void (async () => {
      for (let i = 0; i < 40 && !app.msgs[convId]?.some((m) => m.id === r.id); i++) {
        if (!(await app.loadOlder(convId))) break
      }
      await tick()
      if (app.msgs[convId]?.some((m) => m.id === r.id)) await jump(r.id)
      else app.toast('Message introuvable (supprimé ?)')
    })()
  })

  async function jump(id: string) {
    const need = needFor(id)
    if (!need) { app.toast('Message d\'origine trop ancien (pas encore chargé)'); return }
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

  // Ce que chaque ligne lit (via des accesseurs : une ligne ne se met à jour que si sa réponse change).
  const ctx: RowCtx = {
    get editingId() { return editing?.id ?? null },
    get flashId() { return flash },
    get holdId() { return picker?.m.id ?? confirmDel },
    get confirmDel() { return confirmDel },
    get rovingId() { return roving ?? view.msgs[0]?.id ?? null },
    get known() { return known },
    get canModerate() { return canModerate },
    get canPin() { return canPin },
    get canReact() { return canReact && !isTimedOut },
    get gid() { return gid },
    pin,
    get joining() { return joining },
    startReply, startEdit, openPicker, copy, react, jump, join, del, pDown, pMove, cancelLp,
    askDelete(m) { picker = null; confirmDel = m.id },
    cancelDelete() { confirmDel = null },
    setRoving(id) { if (roving !== id) roving = id },
    openMedia(items, i) { lightbox = { items, i } },
  }
</script>

{#snippet emo(e: string)}{@const c = /^<:([A-Za-z0-9_]{2,32}):([0-9a-f-]{36})>$/.exec(e)}{#if c}{@const x = app.emojiById[c[2]]}{#if x}<img class="cemo" src={app.fileUrl(x.url)} alt=":{c[1]}:">{:else}:{c[1]}:{/if}{:else}{e}{/if}{/snippet}
{#snippet emojiGrid(m: Message | null, cls: string)}
  {@const pick = (e: string) => (m ? react(m, e) : insertEmoji(e))}
  {#if recents.length}
    <div class="eh">Récents</div>
    <div class="eg {cls}">{#each recents as e (e)}<button type="button" class="eb" onclick={() => pick(e)} aria-label={m ? `Réagir avec ${e}` : `Insérer ${e}`}>{@render emo(e)}</button>{/each}</div>
  {/if}
  {#each serverEmojis as s (s.g.id)}
    <div class="eh">{s.g.name}</div>
    <div class="eg {cls}">{#each s.list as e (e.id)}<button type="button" class="eb" onclick={() => pick(emoTag(e))} aria-label=":{e.name}:" title=":{e.name}:"><img class="cemo" src={app.fileUrl(e.url)} alt=":{e.name}:" loading="lazy"></button>{/each}</div>
  {/each}
  <div class="eh">Emojis</div>
  <div class="eg {cls}">{#each EMOJIS as e (e)}<button type="button" class="eb" onclick={() => pick(e)} aria-label={m ? `Réagir avec ${e}` : `Insérer ${e}`}>{e}</button>{/each}</div>
{/snippet}

<div class="mwrap">
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div bind:this={scroller} onscroll={onScroll} onkeydown={onListKey} onloadcapture={stick} onloadedmetadatacapture={stick} class="msgs" class:noava={!app.prefs.avatars} class:t={touch} role="region" aria-label="Messages">
    {#if typers}<div style="font-size:13px;color:var(--muted)">{typers} <span class="dot">●</span><span class="dot" style="animation-delay:.2s">●</span><span class="dot" style="animation-delay:.4s">●</span></div>{/if}
    {#each view.msgs as m (m.id)}
      {@const mt = view.meta.get(m.id)!}
      <MessageRow {m} first={mt.first} day={mt.day} newMark={newFrom === m.id} {ctx} />
    {:else}
      {#if list}<p style="margin:auto;color:var(--muted);font-size:14px;text-align:center;padding:0 12px">{empty}</p>
      {:else}<Skeleton kind="msgs" n={7} label="Chargement des messages" />{/if}
    {/each}
  </div>
  {#if !atBottom && (newWhileUp > 0 || farUp)}
    <button type="button" class="jump" onclick={toPresent}>
      {#if newWhileUp}<b>{plural(newWhileUp, 'nouveau message', 'nouveaux messages')}</b><span aria-hidden="true">·</span>{/if}
      Sauter au plus récent <Icon name="down" size={16} sw={2.4} />
    </button>
  {/if}
  {#if dragDepth > 0}
    <div class="dropz" aria-hidden="true">
      <div class="dropin">
        <span class="dropic"><svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4M7 9l5-5 5 5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg></span>
        <b>Lâche tes fichiers ici</b>
        <span>Photos, vidéos, documents… jusqu'à {MAX_FILES} fichiers, 50 Mo chacun</span>
      </div>
    </div>
  {/if}
  <!-- Annonce des seuls messages qui arrivent (pas de relecture de toute la liste). -->
  <div class="sr" aria-live="polite" aria-atomic="true">{announce}</div>
</div>
{#if dmBlocked}
  <div class="locked msg" role="status">
    <Icon name="lock" size={18} /><span style="flex:1">Tu as bloqué <b>{dmBlocked.display_name}</b> : vous ne pouvez plus vous écrire ni vous appeler.</span>
    <button class="btn" onclick={() => app.unblock(dmBlocked.id).catch((x) => app.toast((x as Error).message))} style="height:36px;background:var(--surface);color:var(--text)">Débloquer</button>
  </div>
{:else if !canSend || isTimedOut}
  <div class="locked msg" role="status">
    <Icon name={isTimedOut ? 'clock' : 'lock'} size={18} />
    {#if isTimedOut}<span>Tu es exclu temporairement de <b>{guild?.name}</b> jusqu'à {new Date(guild!.timeout_until!).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}. Tu peux lire, mais pas écrire ni réagir.</span>
    {:else}<span>Tu n'as pas la permission d'envoyer des messages dans ce salon.</span>{/if}
  </div>
{:else}
<form onsubmit={submit} class="composer" class:tt={touch} style="display:flex;gap:8px;padding:10px;border-top:1px solid var(--border);flex-wrap:wrap;align-items:flex-end;position:relative">
  {#if atList.length}
    <div class="atl" role="listbox" aria-label="Mentionner quelqu'un">
      {#each atList as u, i (u.id)}
        <button type="button" role="option" aria-selected={i === atIdx} class="ati" class:on={i === atIdx} onmousedown={(e) => e.preventDefault()} onclick={() => pickMention(u)}>
          {#if u.id.startsWith('@') || u.id.startsWith('role:')}<span class="atsp" style="background:{u.accent ?? 'var(--accent)'}">@</span>{:else}<Avatar name={u.display_name} seed={u.id} id={u.id} size={24} border={0} />{/if}<b>{u.display_name}</b><span>@{u.username}</span>
        </button>
      {/each}
    </div>
  {/if}
  {#if editing}
    <div class="ctx">
      <span class="ctxl"><Icon name="edit" size={15} /></span>
      <span class="ctxt"><b>Modification du message</b>{#if !touch} <span class="hint">· Échap pour annuler · Entrée pour enregistrer</span>{/if}</span>
      <button type="button" class="ctxx" onclick={cancelEdit} aria-label="Annuler la modification" title="Annuler"><Icon name="x" size={16} /></button>
    </div>
  {:else if replyTo}
    {@const rt = replyTo}
    <div class="ctx">
      <span class="ctxl"><Icon name="reply" size={15} /></span>
      <button type="button" class="ctxt ctxb" onclick={() => jump(rt.id)}>En réponse à <b>{nameOf(rt.author_id)}</b> <span class="hint">{rt.content.slice(0, 80) || 'Pièce jointe'}</span></button>
      <button type="button" class="ctxx" onclick={() => (replyTo = null)} aria-label="Ne plus répondre" title="Annuler la réponse"><Icon name="x" size={16} /></button>
    </div>
  {/if}
  {#if pending.length && !editing}
    <ul class="tray" aria-label="Fichiers à envoyer">
      {#each pending as p (p.key)}
        <li class="pf" class:err={p.state === 'err'} class:done={p.state === 'done'} title={p.err || p.name}>
          {#if p.kind === 'image'}<img src={p.preview} alt="" />
          {:else if p.kind === 'video'}<video src={p.preview} muted preload="metadata"></video>
          {:else}<span class="pfile"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 3h8l5 5v13H6z" /><path d="M14 3v5h5" /></svg><span>{p.name}</span></span>{/if}
          {#if p.state === 'err'}
            <button type="button" class="pretry" onclick={() => start(p)} aria-label="Réessayer {p.name}">Réessayer</button>
          {:else if p.state !== 'done'}
            <span class="pbar" aria-hidden="true"><span style:transform="scaleX({p.state === 'prep' ? 0.04 : Math.max(0.04, p.progress)})"></span></span>
          {/if}
          <span class="psz">{fmtSize(p.size)}</span>
          <button type="button" class="px" onclick={() => unpend(p)} disabled={sending} aria-label="Retirer {p.name}" title="Retirer"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if !editing && canAttach}
    <input bind:this={fileIn} type="file" multiple hidden onchange={(e) => { addFiles(e.currentTarget.files); e.currentTarget.value = '' }} />
    <button type="button" class="ib" onclick={() => fileIn?.click()} aria-label="Joindre des fichiers" title="Joindre des fichiers (ou colle / glisse-les ici)">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9.5" /><path d="M12 8v8M8 12h8" /></svg>
    </button>
  {/if}
  <label for="fz-msg" class="sr">{editing ? 'Modifier le message' : 'Message'}</label>
  <textarea bind:this={ta} id="fz-msg" {value} onkeydown={onKey} oninput={onInput} onpaste={onPaste} onclick={detectAt} onblur={() => setTimeout(() => (atQuery = null), 150)} rows="1" maxlength="4000" {placeholder} autocomplete="off" enterkeyhint={touch ? 'enter' : 'send'} style="flex:1;min-width:0;min-height:44px;max-height:140px;border-radius:12px;border:1px solid {editing ? 'var(--accent)' : 'var(--field)'};background:var(--bg);color:var(--text);padding:11px 14px;font:15px Inter,sans-serif;resize:none;field-sizing:content"></textarea>
  <div class="gifw" use:layer={{ open: emoOpen, close: () => (emoOpen = false), ret: emoBtn }}>
    <!-- Sur téléphone le clavier a déjà ses emojis : le bouton ne sert que pour ceux du serveur. -->
    {#if !touch || guild?.emojis?.length}<button bind:this={emoBtn} type="button" class="ib" class:on={emoOpen} onclick={() => (emoOpen = !emoOpen)} aria-expanded={emoOpen} aria-label="Emojis" title="Emojis"><Icon name="smile" size={22} /></button>{/if}
    {#if emoOpen}<div class="epick in" role="dialog" aria-label="Insérer un emoji">{@render emojiGrid(null, '')}</div>{/if}
  </div>
  {#if !editing}
    <div class="gifw" use:layer={{ open: gifOpen, close: () => (gifOpen = false), ret: gifBtn }}>
      <button bind:this={gifBtn} type="button" class="ib gifb" class:on={gifOpen} onclick={() => (gifOpen = !gifOpen)} aria-expanded={gifOpen} aria-label="Envoyer un GIF" title="GIF">GIF</button>
      {#if gifOpen}<GifPicker pick={sendGif} />{/if}
    </div>
  {/if}
  <button class="btn send" class:ed={!!editing} type="submit" aria-label={slowWait && !editing ? `Mode lent : ${slowWait} s` : sendLabel} disabled={sending || (slowWait > 0 && !editing) || !(value.trim() || (!editing && pending.length))}>
    <span class="sendt">{slowWait && !editing ? `${slowWait} s` : sendLabel}</span>
    <svg class="sendi" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12 20 4l-6 16-2.5-6.5z" /><path d="m11.5 13.5 4-4" /></svg>
  </button>
  {#if slowSecs && !editing}<p class="slowh"><Icon name="clock" size={12} /> Mode lent : un message toutes les {slowSecs >= 60 ? `${Math.round(slowSecs / 60)} min` : `${slowSecs} s`}{slowWait ? ` · encore ${slowWait} s` : ''}</p>{/if}
  {#if err}<p role="alert" style="flex-basis:100%;margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
</form>
{/if}

<svelte:window ondragenter={dEnter} ondragover={dOver} ondragleave={dLeave} ondrop={dDrop} />
{#if lightbox}<Lightbox items={lightbox.items} index={lightbox.i} close={() => (lightbox = null)} />{/if}

{#if picker}
  {@const pm = picker.m}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="scrim clear" role="presentation" onclick={() => (picker = null)}></div>
  <div class="epick" role="dialog" aria-label="Choisir une réaction" style="left:{picker.x}px;top:{picker.y}px" use:layer={{ open: true, close: () => (picker = null), blur: true, ret: picker.from }}>
    {@render emojiGrid(pm, '')}
  </div>
{/if}

{#if sheet}
  {@const sm = sheet}
  {@const smMine = isMine(sm.author_id)}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="scrim" role="presentation" onclick={closeAll}></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Actions du message" use:layer={{ open: true, close: closeAll }}>
    <div class="grab" aria-hidden="true"></div>
    <p class="sprev"><b>{nameOf(sm.author_id)}</b> {sm.content.slice(0, 90) || 'Pièce jointe'}{sm.content.length > 90 ? '…' : ''}</p>
    {#if confirmDel === sm.id}
      <p style="margin:4px 4px 10px;font-size:15px">Supprimer ce message ? Il disparaîtra pour tout le monde.</p>
      <button type="button" class="sact danger" onclick={() => del(sm)}><Icon name="trash" size={20} /> Supprimer</button>
      <button type="button" class="sact" onclick={() => (confirmDel = null)}>Annuler</button>
    {:else}
      <div class="squick" hidden={!canReact || isTimedOut}>
        {#each quick as e (e)}<button type="button" class="qe" class:on={iReacted(e, sm)} onclick={() => react(sm, e)} aria-label="Réagir avec {e}">{@render emo(e)}</button>{/each}
        <button type="button" class="qe more" class:on={sheetMore} onclick={() => (sheetMore = !sheetMore)} aria-expanded={sheetMore} aria-label="Plus d'emojis"><Icon name="smile" size={22} /></button>
      </div>
      {#if sheetMore}<div class="sgrid">{@render emojiGrid(sm, 'big')}</div>{/if}
      <button type="button" class="sact" onclick={() => startReply(sm)}><Icon name="reply" size={20} /> Répondre</button>
      {#if smMine}<button type="button" class="sact" onclick={() => startEdit(sm)}><Icon name="edit" size={20} /> Modifier</button>{/if}
      {#if sm.content}<button type="button" class="sact" onclick={() => copy(sm)}><Icon name="copy" size={20} /> Copier le texte</button>{/if}
      {#if canPin}<button type="button" class="sact" onclick={() => pin(sm)}><Icon name="pin" size={20} /> {sm.pinned ? 'Désépingler' : 'Épingler'}</button>{/if}
      {#if canDelete(sm)}<button type="button" class="sact danger" onclick={() => (confirmDel = sm.id)}><Icon name="trash" size={20} /> Supprimer</button>{/if}
    {/if}
  </div>
{/if}

<style>
  .mwrap { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column }
  /* « Sauter au plus récent » */
  .jump { position: absolute; left: 50%; bottom: 12px; z-index: 4; display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 14px 0 16px; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); font: 600 13px Inter, sans-serif; white-space: nowrap; cursor: pointer; box-shadow: 0 10px 26px rgba(0, 0, 0, .45); transform: translateX(-50%); animation: jumpIn calc(.45s * var(--spd)) var(--ease) both; transition: transform calc(.2s * var(--spd)) var(--ease) }
  .jump:active { transform: translateX(-50%) scale(.95) }
  @media (hover: hover) { .jump:hover { transform: translateX(-50%) translateY(-2px) } }
  @keyframes jumpIn { from { opacity: 0; transform: translate(-50%, 18px) scale(.9) } to { opacity: 1; transform: translateX(-50%) } }

  /* Envoyer : désactivé mais lisible */
  .send { background: var(--accent); color: var(--on-accent) }
  .sendi { display: none }
  /* Téléphone : bouton Envoyer en icône, pour laisser de la place au champ. */
  @media (max-width: 520px) {
    .send:not(.ed) { width: 48px; padding: 0; display: grid; place-items: center }
    .send:not(.ed) .sendt { display: none }
    .send:not(.ed) .sendi { display: block }
    .ib { width: 36px }
  }
  .send:disabled { background: var(--surface2); color: var(--muted); box-shadow: inset 0 0 0 1px var(--border); cursor: default; transform: none }

  /* médias : boutons du champ, fichiers en attente, dépôt */
  .ib { width: 40px; height: 44px; flex-shrink: 0; border: 0; border-radius: 12px; background: transparent; color: var(--muted); display: grid; place-items: center; cursor: pointer; transition: color .2s, background .2s, transform calc(.25s * var(--spd)) var(--ease) }
  .ib:active { transform: scale(.88) }
  .ib.on { color: var(--accent); background: var(--surface2) }
  .gifw { display: contents }
  .gifb { font: 800 12px Inter, sans-serif; letter-spacing: .04em }
  .gifb::before { content: ""; position: absolute; width: 30px; height: 22px; border: 2px solid currentColor; border-radius: 6px }
  .gifb { position: relative }
  .tray { flex-basis: 100%; display: flex; gap: 8px; margin: 0; padding: 2px 2px 4px; list-style: none; overflow-x: auto; scrollbar-width: thin }
  .pf { position: relative; width: 84px; height: 84px; flex-shrink: 0; border-radius: 14px; overflow: hidden; background: var(--surface2); border: 1px solid var(--border); animation: pfIn calc(.45s * var(--spd)) var(--ease) both; transition: border-color .3s }
  .pf.done { border-color: color-mix(in srgb, var(--accent) 55%, var(--border)) }
  .pf.err { border-color: var(--danger) }
  .pf img, .pf video { width: 100%; height: 100%; object-fit: cover; display: block }
  .pfile { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; height: 100%; padding: 22px 6px 10px; color: var(--accent) }
  .pfile span { max-width: 100%; font-size: 11px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .psz { position: absolute; left: 4px; top: 4px; padding: 1px 5px; border-radius: 6px; background: rgba(0, 0, 0, .6); color: #fff; font: 600 10px Inter, sans-serif }
  .pbar { position: absolute; left: 6px; right: 6px; bottom: 6px; height: 4px; border-radius: 2px; background: rgba(0, 0, 0, .45); overflow: hidden }
  .pbar span { display: block; height: 100%; background: var(--accent); transform-origin: left; transition: transform .25s linear }
  .pretry { position: absolute; inset: auto 4px 4px; height: 24px; border: 0; border-radius: 7px; background: var(--danger); color: #fff; font: 700 11px Inter, sans-serif; cursor: pointer }
  .px { position: absolute; top: 4px; right: 4px; width: 24px; height: 24px; border: 0; border-radius: 50%; background: rgba(0, 0, 0, .65); color: #fff; display: grid; place-items: center; cursor: pointer; transition: background .2s, transform calc(.2s * var(--spd)) var(--ease) }
  .tt .px { width: 30px; height: 30px }
  .px:active { transform: scale(.85) }
  @keyframes pfIn { from { opacity: 0; transform: translateY(14px) scale(.8) rotate(-4deg) } to { opacity: 1; transform: none } }
  .dropz { position: absolute; inset: 10px; z-index: 7; display: grid; place-items: center; border-radius: 22px; background: color-mix(in srgb, var(--bg) 78%, transparent); border: 3px dashed var(--accent); pointer-events: none; animation: fade calc(.25s * var(--spd)) both }
  .dropin { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 24px; text-align: center; color: var(--muted); font-size: 14px; animation: up calc(.45s * var(--spd)) var(--ease) both }
  .dropin b { color: var(--text); font-size: 20px }
  .dropic { width: 84px; height: 84px; border-radius: 26px; display: grid; place-items: center; background: var(--accent); color: var(--on-accent); box-shadow: 0 16px 40px color-mix(in srgb, var(--accent) 45%, transparent); animation: bob 1.4s var(--ease) infinite alternate }
  @keyframes bob { from { transform: translateY(4px) rotate(-4deg) } to { transform: translateY(-6px) rotate(4deg) } }

  /* bandeau réponse / modification au-dessus du champ */
  .ctx { flex-basis: 100%; display: flex; align-items: center; gap: 8px; min-width: 0; padding: 4px 4px 4px 10px; border-radius: 10px; background: var(--surface2); border-left: 3px solid var(--accent); font-size: 13px; animation: up calc(.25s * var(--spd)) var(--ease) both }
  .ctxl { color: var(--accent); display: grid }
  .ctxt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text) }
  .ctxb { border: 0; background: transparent; padding: 0; text-align: left; font: 13px Inter, sans-serif; cursor: pointer }
  .hint { color: var(--muted) }
  .ctxx { width: 36px; height: 36px; flex-shrink: 0; border: 0; border-radius: 10px; background: transparent; color: var(--muted); display: grid; place-items: center; cursor: pointer }
  .tt .ctxx { width: 44px; height: 44px }

  /* liste des mentions */
  .atl { position: absolute; left: 10px; right: 10px; bottom: calc(100% + 4px); z-index: 5; display: flex; flex-direction: column; padding: 4px; border-radius: 12px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 -10px 30px rgba(0, 0, 0, .35); animation: up calc(.2s * var(--spd)) var(--ease) both }
  .ati { display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 10px; border: 0; border-radius: 9px; background: transparent; color: var(--text); font: 14px Inter, sans-serif; cursor: pointer; text-align: left }
  .ati span { color: var(--muted); font-size: 12px }
  .ati.on { background: var(--surface2) }

  /* sélecteur d'emojis */
  .scrim { position: fixed; inset: 0; z-index: 48; background: rgba(0, 0, 0, .45); animation: fade calc(.2s * var(--spd)) both }
  .scrim.clear { background: transparent }
  .locked { display: flex; align-items: center; gap: 10px; margin: 10px; padding: 12px 14px; border-radius: 12px; background: var(--surface2); color: var(--muted); font-size: 14px; border: 1px dashed var(--border) }
  .locked b { color: var(--text) }
  .slowh { flex-basis: 100%; margin: 0; display: flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted) }
  .atsp { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; color: #0d0e12; font-weight: 800; font-size: 13px; flex-shrink: 0 }
  :global(.cemo) { width: 1.35em; height: 1.35em; object-fit: contain; vertical-align: -0.3em; display: inline-block }
  .eb :global(.cemo) { width: 26px; height: 26px; vertical-align: middle }
  .epick.in { position: absolute; left: auto; right: 10px; bottom: calc(100% + 6px); max-height: 340px; overflow: auto }
  .epick { position: fixed; z-index: 49; width: 322px; max-width: calc(100vw - 16px); max-height: 380px; overflow: auto; padding: 8px; border-radius: 14px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 18px 40px rgba(0, 0, 0, .45); animation: up calc(.22s * var(--spd)) var(--ease) both }
  .eh { font: 600 12px Inter, sans-serif; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; margin: 4px 4px 2px }
  .eg { display: grid; grid-template-columns: repeat(8, 1fr); gap: 2px }
  .eb { height: 36px; min-width: 0; padding: 0; border: 0; border-radius: 9px; background: transparent; font-size: 21px; line-height: 1; cursor: pointer; transition: transform calc(.15s * var(--spd)) var(--ease), background .15s }
  .eg.big .eb { height: 44px; font-size: 24px }
  @media (hover: hover) {
    .ctxx:hover { background: var(--surface); color: var(--text) }
    .ati:hover { background: var(--surface2) }
    .eb:hover { background: var(--surface2); transform: scale(1.18) }
    .ib:hover { color: var(--accent); background: var(--surface2); transform: translateY(-2px) }
    .px:hover { background: var(--danger) }
  }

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
  #fz-msg::placeholder { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
</style>
