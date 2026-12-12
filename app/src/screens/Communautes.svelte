<script lang="ts">
  import { openMenu, muteEntries, type MenuEntry } from '../lib/menu.svelte'
  // Serveurs (communautés) façon Discord : rangée d'icônes en haut, salons rangés par catégories,
  // discussion, membres groupés par rôle. Les réglages s'ouvrent en plein écran (ServerSettings).
  import { app, touch } from '../lib/store.svelte'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'
  import ChatPanel from '../components/ChatPanel.svelte'
  import CallView from '../components/CallView.svelte'
  import MemberMenu from '../components/MemberMenu.svelte'
  import Pins from '../components/Pins.svelte'
  import { ini, col } from '../lib/util'
  import { copyText } from '../lib/notify'
  import Skeleton from '../components/Skeleton.svelte'
  import { layer, fitY } from '../lib/ui-helpers.svelte'
  import { P, canC, canG, timedOut } from '../lib/perms'
  import type { Channel, Invite, InvitePreview, Member } from '../lib/api'

  type Panel = '' | 'new' | 'invite' | 'create'
  let panel = $state<Panel>('')
  let showMembers = $state(!touch && typeof innerWidth !== 'undefined' && innerWidth > 1100)
  let err = $state('')

  // création / rejoindre
  let newName = $state('')
  let joinCode = $state('')
  let preview = $state<InvitePreview | null>(null)
  let busy = $state(false)

  // invitation
  let invite = $state<Invite | null>(null)
  let inviteAge = $state<number | null>(7 * 86400)
  let sentTo = $state<Record<string, boolean>>({})
  let copied = $state(false)

  // nouveau salon
  let chName = $state('')
  let chKind = $state<'text' | 'voice' | 'category'>('text')
  let chParent = $state('')
  let chPrivate = $state(false)

  /** Clic droit / appui long sur un serveur. */
  function guildMenu(id: string): MenuEntry[] {
    return [{ label: 'Paramètres du serveur', icon: 'gear', run: () => (app.guildSettings = id) }, 'sep', ...muteEntries(id)]
  }
  // membres et menus
  let memberMenu = $state<{ gid: string; uid: string; x: number; y: number } | null>(null)
  let pinsOpen = $state(false)

  const g = $derived(app.currentGuild)
  const ch = $derived(app.currentChannel)
  const canManageCh = $derived(canG(g, P.MANAGE_CHANNELS))
  const canSettings = $derived(canG(g, P.MANAGE_CHANNELS) || canG(g, P.MANAGE_ROLES))
  const canInvite = $derived(canG(g, P.CREATE_INVITE))
  const members = $derived(g ? app.guildMembers[g.id] : undefined)

  // ---------- salons rangés par catégorie
  const ORDER = { text: 0, voice: 1, category: 2 } as const
  const byPos = (a: Channel, b: Channel) => ORDER[a.kind] - ORDER[b.kind] || a.position - b.position || a.name.localeCompare(b.name)
  const tree = $derived.by(() => {
    const all = g?.channels ?? []
    const cats = all.filter((c) => c.kind === 'category').sort((a, b) => a.position - b.position)
    const ids = new Set(cats.map((c) => c.id))
    const loose = all.filter((c) => c.kind !== 'category' && (!c.parent_id || !ids.has(c.parent_id))).sort(byPos)
    return { loose, cats: cats.map((k) => ({ cat: k, kids: all.filter((c) => c.parent_id === k.id && c.kind !== 'category').sort(byPos) })) }
  })
  const voiceChans = $derived(g?.channels.filter((c) => c.kind === 'voice') ?? [])
  /** Je suis dans un salon vocal de ce serveur : on montre l'appel au-dessus du salon texte. */
  const myVoice = $derived(app.inCall ? voiceChans.find((c) => c.id === app.callConv) : undefined)
  let folded = $state<Record<string, boolean>>(JSON.parse(localStorage.getItem('fiscord.cats') || '{}'))
  $effect(() => { localStorage.setItem('fiscord.cats', JSON.stringify(folded)) })
  // Sur téléphone, les salons défilent en une rangée : pas de catégories repliées.
  let narrow = $state(typeof matchMedia !== 'undefined' && matchMedia('(max-width:760px)').matches)
  $effect(() => {
    const mq = matchMedia('(max-width:760px)')
    const f = () => (narrow = mq.matches)
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  })
  const isPrivate = (c: Channel) => !!c.overwrites?.some((o) => o.target_id === c.guild_id && (o.deny & P.VIEW))

  // ---------- glisser-déposer (PC, si on gère les salons)
  let drag = $state<Channel | null>(null)
  let dropAt = $state<string | null>(null)
  function dropOn(target: Channel) {
    const d = drag
    drag = null; dropAt = null
    if (!g || !d || d.id === target.id) return
    if (d.kind === 'category') {
      if (target.kind !== 'category') return
      const cats = tree.cats.map((x) => x.cat).filter((c) => c.id !== d.id)
      cats.splice(cats.findIndex((c) => c.id === target.id), 0, d)
      return app.orderChannels(g.id, cats.map((c, i) => ({ id: c.id, position: i, parent_id: null }))).catch((x) => app.toast((x as Error).message))
    }
    // Sur une catégorie : à la fin de celle-ci. Sur un salon : juste avant lui, dans sa catégorie.
    const parent = target.kind === 'category' ? target.id : (target.parent_id ?? null)
    const sibs = (parent ? tree.cats.find((x) => x.cat.id === parent)?.kids ?? [] : tree.loose).filter((c) => c.id !== d.id)
    const at = target.kind === 'category' ? sibs.length : sibs.findIndex((c) => c.id === target.id)
    sibs.splice(at < 0 ? sibs.length : at, 0, d)
    app.orderChannels(g.id, sibs.map((c, i) => ({ id: c.id, position: i, parent_id: parent }))).catch((x) => app.toast((x as Error).message))
  }
  const dnd = (c: Channel) => canManageCh && !touch ? {
    draggable: true,
    ondragstart: (e: DragEvent) => { drag = c; e.dataTransfer?.setData('text/plain', c.id) },
    ondragend: () => { drag = null; dropAt = null },
    ondragover: (e: DragEvent) => { if (drag && drag.id !== c.id && (drag.kind !== 'category' || c.kind === 'category')) { e.preventDefault(); dropAt = c.id } },
    ondragleave: () => { if (dropAt === c.id) dropAt = null },
    ondrop: (e: DragEvent) => { e.preventDefault(); dropOn(c) },
  } : {}

  // ---------- membres groupés comme Discord : rôles « à part », puis en ligne, puis hors ligne
  $effect(() => {
    const id = g?.id
    void g?.member_count
    if (id && (showMembers || !app.guildMembers[id])) app.loadMembers(id)
  })
  let memQ = $state('')
  const groups = $derived.by(() => {
    if (!g || !members) return []
    const hoisted = [...(g.roles ?? [])].filter((r) => r.hoist).sort((a, b) => b.position - a.position)
    const name = (m: Member) => (m.nick || m.user.display_name).toLowerCase()
    const out: { key: string; title: string; list: Member[] }[] = hoisted.map((r) => ({ key: r.id, title: r.name, list: [] }))
    const online: Member[] = [], offline: Member[] = []
    const q = memQ.trim().toLowerCase()
    for (const m of members) {
      if (q && !(name(m) + ' ' + m.user.username.toLowerCase()).includes(q)) continue
      if (!app.online[m.user.id]) { offline.push(m); continue }
      const h = hoisted.find((r) => m.roles?.includes(r.id))
      if (h) out.find((x) => x.key === h.id)!.list.push(m)
      else online.push(m)
    }
    out.push({ key: '_on', title: 'En ligne', list: online }, { key: '_off', title: 'Hors ligne', list: offline })
    return out.filter((x) => x.list.length).map((x) => ({ ...x, list: x.list.sort((a, b) => name(a).localeCompare(name(b))) }))
  })
  function openMember(uid: string, e: MouseEvent) {
    if (!g) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const right = r.left > innerWidth / 2
    memberMenu = memberMenu?.uid === uid ? null : { gid: g.id, uid, x: right ? Math.max(8, r.left - 290) : Math.min(r.right + 8, innerWidth - 290), y: Math.max(8, Math.min(r.top, innerHeight - 420)) }
  }
  const menuMember = $derived(memberMenu ? app.guildMembers[memberMenu.gid]?.find((m) => m.user.id === memberMenu?.uid) : undefined)

  $effect(() => { app.guild; panel = ''; err = ''; invite = null; memberMenu = null; pinsOpen = false })
  $effect(() => { app.chan; pinsOpen = false })

  async function act(fn: () => Promise<unknown>, ok = '') {
    err = ''; busy = true
    try { await fn(); if (ok) app.toast(ok); return true } catch (x) { err = (x as Error).message; return false } finally { busy = false }
  }
  function open(p: Panel, parent = '') {
    panel = panel === p && !parent ? '' : p
    err = ''
    if (panel === 'invite' && g) { sentTo = {}; makeInvite() }
    if (panel === 'new') { newName = ''; joinCode = ''; preview = null }
    if (panel === 'create') { chName = ''; chKind = 'text'; chParent = parent; chPrivate = false }
  }
  async function create(e: Event) {
    e.preventDefault()
    const n = newName.trim()
    if (!n) return
    if (await act(() => app.createGuild(n))) { panel = 'invite'; sentTo = {}; makeInvite() }
  }
  async function look(e: Event) {
    e.preventDefault()
    if (!joinCode.trim()) return
    preview = null
    await act(async () => { preview = await app.previewInvite(joinCode) })
  }
  async function join() { if (await act(() => app.joinGuild(preview?.code ?? joinCode))) panel = '' }
  async function makeInvite() {
    if (!g) return
    invite = null
    await act(async () => { invite = await app.createInvite(g.id, inviteAge) })
  }
  async function copyInvite() {
    if (invite && await copyText(invite.code)) { copied = true; setTimeout(() => (copied = false), 1600) }
  }
  let copiedLink = $state(false)
  async function copyLink() {
    if (invite && await copyText(`${app.server}/i/${invite.code}`)) { copiedLink = true; setTimeout(() => (copiedLink = false), 1600) }
  }
  async function sendTo(id: string) {
    if (!invite || !g) return
    if (await act(() => app.sendInviteTo(id, invite!.code, g.name))) sentTo[id] = true
  }
  async function newChannel(e: Event) {
    e.preventDefault()
    if (!chName.trim() || !g) return
    const gid = g.id, n = chName, k = chKind, par = chKind === 'category' ? null : chParent || null, priv = chPrivate
    const ok = await act(async () => {
      const c = await app.createChannel(n, k, par)
      if (priv && c) await app.putOverwrite(c.id, gid, 'role', 0, P.VIEW)
    }, k === 'category' ? 'Catégorie créée' : 'Salon créé')
    if (ok) panel = ''
  }
</script>

<section class="scr gld" style="display:flex;flex-direction:column;gap:10px;min-height:0">
  <div class="gtop">
    <!-- Rangée des serveurs -->
    <nav aria-label="Tes serveurs" class="glist">
      {#each app.guilds as s (s.id)}
        {@const unread = s.channels.some((c) => c.unread > 0)}
        <button class="gicon" class:on={app.guild === s.id} class:muted={app.isMuted(s.id)} onclick={() => app.pickGuild(s.id)} oncontextmenu={(e) => openMenu(e, guildMenu(s.id), s.name)} data-tip={s.name} aria-label="{s.name}{unread ? ', non lu' : ''}{app.isMuted(s.id) ? ', en sourdine' : ''}" aria-current={app.guild === s.id ? 'true' : undefined} style="--c:{col(s.name)}">
          {#if s.icon_url}<img src={app.fileUrl(s.icon_url)} alt="">{:else}{ini(s.name)}{/if}
          {#if unread && app.guild !== s.id && !app.isMuted(s.id)}<span class="gdot"></span>{/if}
          {#if app.isMuted(s.id)}<span class="gmute"><Icon name="belloff" size={12} sw={2.4} /></span>{/if}
        </button>
      {/each}
      <button class="gicon add" class:on={panel === 'new'} onclick={() => open('new')} title="Créer ou rejoindre un serveur" aria-label="Créer ou rejoindre un serveur"><Icon name="plus" sw={2.4} /></button>
    </nav>
    {#if g && panel !== 'new'}
      <!-- En-tête du serveur (avec sa bannière) -->
      <div class="ghead" class:bnr={!!g.banner_url} style={g.banner_url ? `--bn:url(${app.fileUrl(g.banner_url)})` : ''}>
        <h1 style="margin:0;font:700 20px 'Space Grotesk',sans-serif;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{g.name}</h1>
        {#if timedOut(g.timeout_until, app.now)}<span class="tmo" title="Exclu temporairement"><Icon name="clock" size={14} />Exclu jusqu'à {new Date(g.timeout_until!).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>{/if}
        <span style="flex:1"></span>
        {#if canInvite}<button class="btn" class:on={panel === 'invite'} onclick={() => open('invite')} style="background:var(--accent);color:var(--on-accent)">Inviter</button>{/if}
        <button class="nb" class:on={showMembers} onclick={() => (showMembers = !showMembers)} aria-pressed={showMembers} aria-label="Membres" title="Membres" style="font-size:13px">{g.member_count} <span class="hide-sm">membres</span></button>
        <button class="nb" class:muted-on={app.isMuted(g.id)} onclick={(e) => openMenu(e.currentTarget, muteEntries(g.id), 'Notifications du serveur')} aria-haspopup="menu" aria-label={app.isMuted(g.id) ? `Serveur en sourdine ${app.muteLabel(g.id)}` : 'Rendre le serveur muet'} data-tip={app.isMuted(g.id) ? `Muet ${app.muteLabel(g.id)}` : 'Rendre muet'}><Icon name={app.isMuted(g.id) ? 'belloff' : 'bell'} /></button>
        <button class="nb" onclick={() => (app.guildSettings = g.id)} aria-label="Paramètres du serveur" title="Paramètres du serveur"><Icon name="gear" /></button>
      </div>
    {/if}
  </div>

  {#if panel === 'new' || !app.guilds.length}
    <div class="g-new">
      {#if !app.guilds.length}
        <div style="grid-column:1/-1;text-align:center;padding:10px 0 4px">
          <h1 style="margin:0 0 6px;font:700 24px 'Space Grotesk',sans-serif">Tu n'es dans aucun serveur</h1>
          <p style="margin:0;color:var(--muted);font-size:14px">Un serveur, c'est un endroit à vous, avec des salons pour parler de tout. Crée le tien ou rejoins celui d'un pote.</p>
        </div>
      {/if}
      <form class="card flat it" onsubmit={create} style="padding:18px;display:flex;flex-direction:column;gap:10px">
        <h2 style="margin:0;font-size:17px">Créer un serveur</h2>
        <p style="margin:0;font-size:13px;color:var(--muted)">Il commence avec une catégorie de salons textuels (#général) et une de salons vocaux. Tu en es le propriétaire.</p>
        <label for="g-new" class="sr">Nom du serveur</label>
        <input id="g-new" class="field" bind:value={newName} maxlength="40" placeholder="Ex. Les potes" autocomplete="off">
        <button class="btn" type="submit" disabled={busy || !newName.trim()} style="background:var(--accent);color:var(--on-accent);opacity:{newName.trim() ? 1 : 0.55}">Créer</button>
      </form>
      <div class="card flat it" style="animation-delay:60ms;padding:18px;display:flex;flex-direction:column;gap:10px">
        <h2 style="margin:0;font-size:17px">Rejoindre un serveur</h2>
        <p style="margin:0;font-size:13px;color:var(--muted)">Colle le code d'invitation qu'un ami t'a donné (ex. K7PQ2M8A).</p>
        <form onsubmit={look} style="display:flex;gap:8px">
          <label for="g-join" class="sr">Code d'invitation</label>
          <input id="g-join" class="field" bind:value={joinCode} oninput={() => (preview = null)} placeholder="Code ou lien" autocapitalize="characters" autocomplete="off" spellcheck="false" style="flex:1">
          <button class="btn" type="submit" disabled={busy || !joinCode.trim()} style="background:var(--surface2);color:var(--text)">Voir</button>
        </form>
        {#if preview}
          <div class="msg" style="display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:12px;background:var(--bg)">
            <div style="display:flex;align-items:center;gap:12px">
              <span class="gicon static" style="--c:{col(preview.guild_name)}">{#if preview.icon_url}<img src={app.fileUrl(preview.icon_url)} alt="">{:else}{ini(preview.guild_name)}{/if}</span>
              <span style="flex:1;min-width:0"><b style="display:block">{preview.guild_name}</b><span style="font-size:12px;color:var(--muted)">{preview.member_count} membre{preview.member_count > 1 ? 's' : ''}</span></span>
              <button class="btn" onclick={join} disabled={busy} style="background:#23854f;color:#fff">{preview.already_member ? 'Ouvrir' : 'Rejoindre'}</button>
            </div>
            {#if preview.description}<p style="margin:0;font-size:13px;color:var(--muted);white-space:pre-line">{preview.description}</p>{/if}
          </div>
        {/if}
      </div>
      {#if err}<p role="alert" class="msg" style="grid-column:1/-1;margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
    </div>
  {/if}

  {#if g && panel !== 'new'}


    {#if panel === 'invite'}
      <div class="card flat msg gpanel" use:layer={{ open: true, close: () => (panel = '') }}>
        <h2 style="margin:0;font-size:16px">Inviter dans {g.name}</h2>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span style="font-size:13px;color:var(--muted)">Expire après</span>
          {#each [[3600, '1 heure'], [86400, '1 jour'], [7 * 86400, '7 jours'], [null, 'Jamais']] as [v, l] (l)}<button class="seg" class:on={inviteAge === v} onclick={() => { inviteAge = v as number | null; makeInvite() }}>{l}</button>{/each}
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <code style="flex:1;min-width:160px;font:700 20px 'JetBrains Mono',monospace;letter-spacing:2px;padding:10px 14px;border-radius:12px;background:var(--bg);border:1px solid var(--border)">{invite?.code ?? '…'}</code>
          <button class="btn" onclick={copyLink} disabled={!invite} style="background:var(--accent);color:var(--on-accent)">{copiedLink ? 'Lien copié !' : 'Copier le lien'}</button>
          <button class="btn" onclick={copyInvite} disabled={!invite} style="background:var(--surface2);color:var(--text)">{copied ? 'Copié !' : 'Copier le code'}</button>
        </div>
        <p style="margin:0;font-size:12px;color:var(--muted)">Le lien marche même pour quelqu'un qui n'a pas encore Fiscord : il explique où télécharger l'appli, et le compte créé avec entre directement ici. Déjà sur Fiscord ? Communautés → + → Rejoindre. Ou envoie-le directement :</p>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow:auto">
          {#each app.friends.friends as f (f.id)}
            <div style="display:flex;align-items:center;gap:10px">
              <Avatar name={f.display_name} seed={f.id} id={f.id} size={32} border={0} />
              <span style="flex:1;min-width:0;font-size:14px">{f.display_name} <span style="color:var(--muted);font-size:12px">@{f.username}</span></span>
              <button class="btn" onclick={() => sendTo(f.id)} disabled={!invite || sentTo[f.id] || busy} style="height:36px;background:var(--surface2);color:var(--text)">{sentTo[f.id] ? 'Envoyée' : 'Envoyer'}</button>
            </div>
          {:else}
            <p style="margin:0;font-size:13px;color:var(--muted)">Ajoute des amis (onglet Amis) pour leur envoyer l'invitation en un clic.</p>
          {/each}
        </div>
        {#if err}<p role="alert" style="margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
        <button class="btn" onclick={() => (panel = '')} style="align-self:flex-end;background:transparent;color:var(--muted)">Fermer</button>
      </div>
    {:else if panel === 'create'}
      <form class="card flat msg gpanel" onsubmit={newChannel} use:layer={{ open: true, close: () => (panel = '') }}>
        <h2 style="margin:0;font-size:16px">{chKind === 'category' ? 'Créer une catégorie' : 'Créer un salon'}</h2>
        <span style="display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px;align-self:flex-start;flex-wrap:wrap">
          <button type="button" class="seg" class:on={chKind === 'text'} onclick={() => (chKind = 'text')}># Texte</button>
          <button type="button" class="seg" class:on={chKind === 'voice'} onclick={() => (chKind = 'voice')}>🔊 Vocal</button>
          <button type="button" class="seg" class:on={chKind === 'category'} onclick={() => (chKind = 'category')}>Catégorie</button>
        </span>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <label for="g-ch" class="sr">Nom</label>
          <input id="g-ch" class="field" bind:value={chName} maxlength="32" placeholder={chKind === 'category' ? 'Ex. Jeux' : chKind === 'voice' ? 'Ex. Gaming' : 'Ex. memes'} style="flex:1;min-width:160px">
          {#if chKind !== 'category' && tree.cats.length}
            <select class="field" bind:value={chParent} aria-label="Catégorie" style="width:auto;min-width:160px">
              <option value="">Sans catégorie</option>
              {#each tree.cats as k (k.cat.id)}<option value={k.cat.id}>{k.cat.name}</option>{/each}
            </select>
          {/if}
        </div>
        {#if canG(g, P.MANAGE_ROLES)}
          <label style="display:flex;align-items:center;gap:10px;font-size:14px;cursor:pointer"><input type="checkbox" bind:checked={chPrivate} style="accent-color:var(--accent);width:18px;height:18px"><Icon name="lock" size={15} />{chKind === 'category' ? 'Catégorie privée' : 'Salon privé'} <span style="color:var(--muted);font-size:12px">(règle qui peut le voir ensuite dans ses paramètres)</span></label>
        {/if}
        {#if err}<p role="alert" style="margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
        <span style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" type="button" onclick={() => (panel = '')} style="background:transparent;color:var(--muted)">Annuler</button>
          <button class="btn" type="submit" disabled={busy || !chName.trim()} style="background:var(--accent);color:var(--on-accent);opacity:{chName.trim() ? 1 : 0.55}">Créer</button>
        </span>
      </form>
    {/if}

    <div class="gbody">
      <!-- Salons -->
      <nav class="gchans card flat" aria-label="Salons">
        {#if canManageCh}<button class="gadd" onclick={() => open('create')} title="Créer un salon ou une catégorie"><Icon name="plus" size={15} sw={2.4} /><span>Créer</span></button>{/if}
        {#snippet chan(c: Channel)}
          {@const n = app.inRoom(c.id).length}
          <span class="gchan-row" class:drop={dropAt === c.id} {...dnd(c)}>
            {#if c.kind === 'text'}
              <button class="gchan" class:on={app.chan === c.id} class:unread={c.unread > 0 && app.chan !== c.id && !app.isMuted(c.id)} class:muted={app.isMuted(c.id)} onclick={() => app.pickChannel(c.id)} oncontextmenu={(e) => openMenu(e, muteEntries(c.id), '#' + c.name)} aria-current={app.chan === c.id ? 'true' : undefined}>
                <span class="ci"><Icon name={isPrivate(c) ? 'lock' : 'hash'} size={15} /></span><span class="cn">{c.name}</span>{#if (c.slowmode_secs ?? 0) > 0}<span class="cmeta" title="Mode lent"><Icon name="clock" size={12} /></span>{/if}{#if app.isMuted(c.id)}<span class="cmeta" title="Muet {app.muteLabel(c.id)}"><Icon name="belloff" size={12} /></span>{/if}{#if c.unread > 0 && app.chan !== c.id}<span class="sr">, non lu</span>{/if}
              </button>
            {:else}
              <button class="gchan" class:on={app.callConv === c.id} onclick={() => app.joinCall(c.id)} disabled={app.joining === c.id || (!canC(g, c, P.CONNECT))}
                aria-label="Salon vocal {c.name}{n ? `, ${n} dedans` : ''}" title={!canC(g, c, P.CONNECT) ? 'Tu ne peux pas te connecter ici' : app.callConv === c.id ? 'Tu es dedans' : 'Rejoindre'}>
                <span class="ci"><Icon name={isPrivate(c) ? 'lock' : 'speaker'} size={15} /></span><span class="cn">{c.name}</span>{#if c.user_limit}<span class="cmeta lim" class:full={n >= c.user_limit}>{String(n).padStart(2, '0')}/{String(c.user_limit).padStart(2, '0')}</span>{/if}{#if app.joining === c.id}<span class="soon">…</span>{/if}
              </button>
            {/if}
            {#if canSettings}<button class="gpen" onclick={() => (app.chanSettings = c.id)} aria-label="Paramètres du salon {c.name}" title="Paramètres du salon"><Icon name="gear" size={14} /></button>{/if}
          </span>
          {#if c.kind === 'voice' && n}
            <span class="vin">
              {#each app.inRoom(c.id) as uid (uid)}
                {@const mm = members?.find((x) => x.user.id === uid)}
                <button class="vwho" onclick={(e) => openMember(uid, e)}><Avatar name={app.user(uid)?.display_name ?? '?'} seed={uid} id={uid} size={20} font={9} border={0} /><span style="color:{app.colorIn(g?.id, uid) ?? 'inherit'}">{app.nameIn(g?.id, uid)}</span>{#if mm?.voice_muted}<span class="mut" title="Micro coupé par un modérateur"><Icon name="micoff" size={12} /></span>{/if}</button>
              {/each}
            </span>
          {/if}
        {/snippet}
        {#each tree.loose as c (c.id)}{@render chan(c)}{/each}
        {#each tree.cats as k (k.cat.id)}
          <div class="gcat-row" class:drop={dropAt === k.cat.id} {...dnd(k.cat)}>
            <button class="gcat" onclick={() => (folded[k.cat.id] = !folded[k.cat.id])} aria-expanded={!folded[k.cat.id]}>
              <span class="chv" class:shut={folded[k.cat.id]}><Icon name="chev" size={12} sw={3} /></span>{#if isPrivate(k.cat)}<Icon name="lock" size={11} />{/if}<span class="cn">{k.cat.name}</span>
            </button>
            {#if canManageCh}<button class="gpen" onclick={() => open('create', k.cat.id)} aria-label="Créer un salon dans {k.cat.name}" title="Créer un salon ici"><Icon name="plus" size={14} sw={2.4} /></button>{/if}
            {#if canSettings}<button class="gpen" onclick={() => (app.chanSettings = k.cat.id)} aria-label="Paramètres de la catégorie {k.cat.name}" title="Paramètres de la catégorie"><Icon name="gear" size={14} /></button>{/if}
          </div>
          <div class="gkids">
            {#each k.kids as c (c.id)}
              {#if !folded[k.cat.id] || narrow || app.chan === c.id || app.callConv === c.id}{@render chan(c)}{/if}
            {/each}
          </div>
        {/each}
        {#if !g.channels.length}<p style="margin:8px;font-size:13px;color:var(--muted)">Aucun salon visible pour toi.</p>{/if}
      </nav>

      <!-- Salon ouvert -->
      <div class="card flat chat">
        {#if myVoice}
          <div style="display:flex;align-items:center;gap:8px;padding:8px 14px 0"><span class="live"></span><b style="font-size:14px">🔊 {myVoice.name}</b></div>
          <CallView />
        {/if}
        {#if ch?.conversation_id}
          <div style="position:relative;display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid var(--border);min-width:0">
            <h2 style="margin:0;font:700 17px 'Space Grotesk',sans-serif;white-space:nowrap;display:flex;align-items:center;gap:6px"><Icon name={isPrivate(ch) ? 'lock' : 'hash'} size={17} />{ch.name}</h2>
            {#if ch.topic}<span style="font-size:13px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0">{ch.topic}</span>{/if}
            <span style="flex:1"></span>
            {#if app.cut}<span role="status" style="font-size:12px;font-weight:600;color:var(--accent)">Reconnexion…</span>{/if}
            {#if (ch.slowmode_secs ?? 0) > 0}<span class="slow" title="Mode lent : un message toutes les {ch.slowmode_secs} s"><Icon name="clock" size={14} />{ch.slowmode_secs! >= 60 ? `${Math.round(ch.slowmode_secs! / 60)} min` : `${ch.slowmode_secs} s`}</span>{/if}
            <div use:layer={{ open: pinsOpen, close: () => (pinsOpen = false) }} style="position:relative;display:flex;align-items:center;gap:4px">
              {#if ch.conversation_id}<button class="nb" onclick={() => { app.searchScope = ch.conversation_id; app.search = true }} aria-label="Chercher dans #{ch.name}" data-tip="Chercher dans le salon" style="width:38px;height:38px"><Icon name="search" size={18} /></button>{/if}
              <button class="nb" class:on={pinsOpen} onclick={() => (pinsOpen = !pinsOpen)} aria-expanded={pinsOpen} aria-label="Messages épinglés" title="Messages épinglés" style="width:38px;height:38px"><Icon name="pin" size={18} /></button>
              {#if pinsOpen}<div style="position:absolute;right:0;top:44px;z-index:20"><Pins convId={ch.conversation_id} onclose={() => (pinsOpen = false)} /></div>{/if}
            </div>
          </div>
          <ChatPanel convId={ch.conversation_id} placeholder="Écrire dans #{ch.name}" empty="Bienvenue dans #{ch.name} ! C'est le début du salon." />
        {:else}
          <p style="margin:auto;color:var(--muted);padding:20px;text-align:center">Choisis un salon.</p>
        {/if}
      </div>

      <!-- Membres -->
      {#if showMembers}
        <aside class="gmembers card flat msg" aria-label="Membres">
          {#if !members}<span class="mgh">Membres</span><Skeleton kind="rows" n={5} label="Chargement des membres" />{:else}
            {#if members.length > 8}
              <label class="sr" for="mem-q">Chercher un membre</label>
              <input id="mem-q" class="field memq" bind:value={memQ} placeholder="Chercher un membre…" autocomplete="off">
            {/if}
            {#if memQ.trim() && !groups.length}<p class="mcs" style="padding:8px">Personne ne s'appelle comme ça ici.</p>{/if}
            {#each groups as grp (grp.key)}
              <span class="mgh">{grp.title} — {grp.list.length}</span>
              {#each grp.list as m (m.user.id)}
                {@const on = !!app.online[m.user.id]}
                <button class="gmem" class:off={!on} class:sel={memberMenu?.uid === m.user.id} onclick={(e) => openMember(m.user.id, e)} aria-expanded={memberMenu?.uid === m.user.id}>
                  <Avatar name={m.user.display_name} seed={m.user.id} id={m.user.id} size={32} border={0} dot={on ? '#5fd08a' : ''} />
                  <span class="mn"><span style="color:{app.colorIn(g.id, m.user.id) ?? 'var(--text)'}">{m.nick || m.user.display_name}</span>{#if app.customOf(m.user.id)?.text}<span class="mcs">{app.customOf(m.user.id)?.emoji ?? ''} {app.customOf(m.user.id)?.text}</span>{/if}</span>
                  {#if m.user.id === g.owner_id}<span title="Propriétaire" style="font-size:13px">👑</span>{:else if m.role === 'admin'}<span class="grole">Admin</span>{/if}
                  {#if timedOut(m.timeout_until, app.now)}<span title="Exclu temporairement" style="color:var(--danger);display:grid"><Icon name="clock" size={13} /></span>{/if}
                  {#if m.voice_muted}<span title="Micro coupé par un modérateur" style="color:var(--danger);display:grid"><Icon name="micoff" size={13} /></span>{/if}
                </button>
              {/each}
            {/each}
          {/if}
          {#if err && !panel}<p role="alert" style="margin:6px 0 0;font-size:12px;color:var(--danger)">{err}</p>{/if}
        </aside>
      {/if}
    </div>
  {/if}

  {#if memberMenu && menuMember && g}
    <div class="mpop card flat" style="left:{memberMenu.x}px;top:{memberMenu.y}px" use:layer={{ open: true, close: () => (memberMenu = null) }} use:fitY={memberMenu.uid}>
      <MemberMenu {g} m={menuMember} onclose={() => (memberMenu = null)} />
    </div>
  {/if}
</section>

<style>
  /* Rangée des serveurs et en-tête du serveur sur la même ligne (on gagne ~60 px pour les messages). */
  .gtop{display:flex;align-items:center;gap:14px;flex-shrink:0;min-width:0}
  .gtop .ghead{flex:1;min-width:0}
  .glist{display:flex;gap:10px;overflow-x:auto;padding:4px 2px 6px;flex-shrink:1;min-width:0;max-width:55%;scrollbar-width:thin}
  .gmute{position:absolute;right:-4px;bottom:-4px;width:20px;height:20px;border-radius:50%;background:var(--surface2);color:var(--muted);display:grid;place-items:center;box-shadow:0 0 0 2px var(--bg)}
  .gicon.muted:not(.on){opacity:.65}
  .gchan.muted .cn{opacity:.55}
  .muted-on{color:var(--accent)}
  .gicon{position:relative;flex-shrink:0;width:52px;height:52px;border-radius:18px;border:0;cursor:pointer;background:var(--c,var(--surface2));color:#0d0e12;font:700 18px 'Space Grotesk',sans-serif;display:grid;place-items:center;transition:border-radius calc(.3s*var(--spd)) var(--ease),transform calc(.25s*var(--spd)) var(--ease),box-shadow .2s;padding:0}
  .gicon img{width:100%;height:100%;object-fit:cover;border-radius:inherit}
  .gicon:hover{border-radius:14px;transform:translateY(-2px)}
  .gicon.on{border-radius:14px;box-shadow:0 0 0 3px var(--bg),0 0 0 5px var(--accent)}
  .gicon.add{background:var(--surface2);color:var(--accent);border:1px dashed var(--muted)}
  .gicon.add.on{background:var(--accent);color:var(--on-accent)}
  .gicon.static{width:44px;height:44px;cursor:default;overflow:hidden}
  .gdot{position:absolute;top:-2px;right:-2px;width:12px;height:12px;border-radius:50%;background:var(--text);box-shadow:0 0 0 3px var(--bg)}
  .g-new{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:14px;align-content:start}
  .ghead{position:relative;display:flex;align-items:center;gap:10px;flex-shrink:0;min-width:0;border-radius:14px}
  .ghead.bnr{padding:14px 14px;background:linear-gradient(90deg,color-mix(in srgb,var(--bg) 82%,transparent),color-mix(in srgb,var(--bg) 30%,transparent)),var(--bn) center/cover;border:1px solid var(--border)}
  .tmo{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:999px;background:color-mix(in srgb,var(--danger) 20%,transparent);color:var(--danger);font-size:12px;font-weight:700;white-space:nowrap}
  .gpanel{padding:14px;display:flex;flex-direction:column;gap:10px;flex-shrink:0;max-height:55%;overflow:auto}
  .gbody{flex:1;min-height:0;display:flex;gap:10px}
  .gchans{width:230px;flex-shrink:0;padding:8px 6px;display:flex;flex-direction:column;gap:1px;overflow-y:auto}
  .gadd{display:flex;align-items:center;gap:6px;height:32px;padding:0 10px;margin-bottom:4px;border:1px dashed var(--border);border-radius:10px;background:transparent;color:var(--muted);font:600 13px Inter,sans-serif;cursor:pointer}
  .gadd:hover{color:var(--text);border-color:var(--muted)}
  .gcat-row{display:flex;align-items:center;margin-top:8px;border-radius:8px}
  .gcat{flex:1;min-width:0;display:flex;align-items:center;gap:4px;border:0;background:none;cursor:pointer;font:700 12px Inter,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);padding:6px 4px;text-align:left}
  .gcat:hover{color:var(--text)}
  .mgh{display:block;flex-shrink:0;font:700 12px Inter,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);padding:12px 8px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .mgh:first-child{padding-top:4px}
  .gcat .cn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .chv{display:grid;transition:transform calc(.25s*var(--spd)) var(--ease)}
  .chv.shut{transform:rotate(-90deg)}
  .gkids{display:flex;flex-direction:column;gap:1px}
  .drop{box-shadow:inset 0 2px 0 var(--accent)}
  .gcat-row.drop{background:color-mix(in srgb,var(--accent) 15%,transparent);box-shadow:none}
  .gchan-row{display:flex;align-items:center;border-radius:10px}
  .gchan-row[draggable="true"]{cursor:grab}
  .gchan{flex:1;min-width:0;display:flex;align-items:center;gap:6px;text-align:left;height:36px;padding:0 8px;border:0;border-radius:10px;background:transparent;color:var(--muted);font:500 14px Inter,sans-serif;cursor:pointer;white-space:nowrap;transition:background .2s,color .2s}
  .gchan .ci{display:grid;opacity:.75;flex-shrink:0}
  .gchan .cn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
  .cmeta{display:grid;opacity:.7;font-size:12px;font-weight:700}
  .cmeta.lim{display:inline-block;padding:1px 5px;border-radius:6px;background:var(--bg);font-family:'JetBrains Mono',monospace}
  .cmeta.full{color:var(--danger)}
  .gchan:hover:not(:disabled){background:var(--surface2);color:var(--text)}
  .gchan.on{background:var(--surface2);color:var(--text);font-weight:700}
  .gchan.unread{color:var(--text);font-weight:700}
  .gchan:disabled{cursor:not-allowed;opacity:.6}
  .soon{font-size:11px;font-weight:700;padding:2px 6px;border-radius:6px;background:var(--bg);margin-left:4px}
  .gpen{width:28px;height:28px;flex-shrink:0;border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;display:grid;place-items:center;opacity:0;transition:opacity .15s}
  .gchan-row:hover .gpen,.gcat-row:hover .gpen,.gpen:focus-visible{opacity:.8}
  .gpen:hover{opacity:1!important;background:var(--surface2);color:var(--text)}
  .vin{display:flex;flex-direction:column;gap:1px;padding:0 0 4px 22px}
  .vwho{display:flex;align-items:center;gap:6px;font:500 12px Inter,sans-serif;color:var(--muted);min-width:0;border:0;background:none;padding:3px 6px;border-radius:8px;cursor:pointer;text-align:left}
  .vwho:hover{background:var(--surface2);color:var(--text)}
  .vwho span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .vwho .mut{color:var(--danger);display:grid}
  .slow{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;color:var(--muted)}
  .memq{height:38px;margin:2px 2px 6px;font-size:14px;flex-shrink:0}
  .gmembers{width:240px;flex-shrink:0;padding:6px 6px;overflow-y:auto;display:flex;flex-direction:column;gap:1px}
  .gmem{width:100%;display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 8px;border:0;border-radius:10px;background:transparent;color:var(--text);font:500 14px Inter,sans-serif;cursor:pointer;text-align:left}
  .gmem:hover,.gmem.sel{background:var(--surface2)}
  .gmem.off{opacity:.5}
  .gmem.off:hover{opacity:.85}
  .mn{flex:1;min-width:0;display:flex;flex-direction:column}
  .mn > span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mcs{font-size:12px;color:var(--muted)}
  .grole{font-size:11px;font-weight:700;padding:2px 6px;border-radius:6px;background:var(--surface2);color:var(--muted)}
  .mpop{position:fixed;z-index:25;background:var(--surface2);box-shadow:0 18px 40px rgba(0,0,0,.5);max-height:calc(100vh - 16px);overflow:auto;animation:mp calc(.22s*var(--spd)) var(--ease)}
  @keyframes mp{from{opacity:0;transform:translateY(-6px) scale(.97)}}
  /* Clavier ouvert sur téléphone : on garde la place pour les messages. */
  @media (max-height:520px){ .glist,.gchans{display:none} .ghead{display:none} }
  @media (max-width:760px){
    .gtop{flex-direction:column;align-items:stretch;gap:8px}
    .glist{max-width:none}
    .gbody{flex-direction:column;position:relative}
    .gchans{width:auto;flex-direction:row;align-items:center;overflow-x:auto;overflow-y:hidden;padding:6px;flex:0 0 auto}
    .gcat-row{display:none}
    .gadd{flex:0 0 auto;margin:0 4px 0 0;height:36px;padding:0 10px}
    .gadd span{display:none}
    .gkids{display:contents}
    .gchan{flex:0 0 auto;max-width:180px}
    .gpen{display:none}
    .gchan-row:has(.gchan.on) .gpen{display:grid;opacity:.8}
    .vin{flex-direction:row;padding:0;flex:0 0 auto}
    .vwho span{display:none}
    .gmembers{position:absolute;inset:0;width:auto;z-index:5;box-shadow:0 20px 40px rgba(0,0,0,.5)}
    .ghead .btn{padding:0 12px}
    .gpanel{max-height:70%}
  }
</style>