<script lang="ts">
  // Serveurs (communautés) façon Discord : rangée d'icônes en haut, salons, discussion, membres.
  import { app, touch } from '../lib/store.svelte'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'
  import ChatPanel from '../components/ChatPanel.svelte'
  import CallView from '../components/CallView.svelte'
  import { ini, col } from '../lib/util'
  import { copyText } from '../lib/notify'
  import Confirm from '../components/Confirm.svelte'
  import Skeleton from '../components/Skeleton.svelte'
  import { ask } from '../lib/ui-helpers.svelte'
  import type { Member, Invite, User, Role } from '../lib/api'

  type Panel = '' | 'new' | 'invite' | 'settings' | 'channel'
  let panel = $state<Panel>('')
  let showMembers = $state(!touch && typeof innerWidth !== 'undefined' && innerWidth > 1100)
  let err = $state('')
  let info = $state('')

  // création / rejoindre
  let newName = $state('')
  let joinCode = $state('')
  let preview = $state<{ code: string; guild_name: string; member_count: number; already_member: boolean } | null>(null)
  let busy = $state(false)

  // invitation
  let invite = $state<Invite | null>(null)
  let inviteAge = $state<number | null>(7 * 86400)
  let sentTo = $state<Record<string, boolean>>({})
  let copied = $state(false)

  // réglages
  let rename = $state('')
  let chName = $state('')
  let chKind = $state<'text' | 'voice'>('text')
  let chEdit = $state<{ id: string; name: string; topic: string } | null>(null)
  let confirmDel = $state('')
  let confirmLeave = $state(false)
  let bans = $state<User[]>([])

  // membres
  let members = $state<Member[]>([])
  /** Serveur dont la liste de membres est affichée (sinon : squelette). */
  let membersOf = $state<string | null>(null)
  let memberMenu = $state<string | null>(null)

  const g = $derived(app.currentGuild)
  const ch = $derived(app.currentChannel)
  const isAdmin = $derived(g?.my_role === 'owner' || g?.my_role === 'admin')
  const isOwner = $derived(g?.my_role === 'owner')
  const textChans = $derived(g?.channels.filter((c) => c.kind === 'text') ?? [])
  const voiceChans = $derived(g?.channels.filter((c) => c.kind === 'voice') ?? [])
  /** Je suis dans un salon vocal de ce serveur : on montre l'appel au-dessus du salon texte. */
  const myVoice = $derived(app.inCall ? voiceChans.find((c) => c.id === app.callConv) : undefined)
  const ROLE: Record<Role, string> = { owner: 'Propriétaire', admin: 'Admin', member: 'Membre' }
  const AGES: [number | null, string][] = [[3600, '1 heure'], [86400, '1 jour'], [7 * 86400, '7 jours'], [null, 'Jamais']]

  // Recharge les membres quand on change de serveur ou que le serveur bouge.
  $effect(() => {
    const id = g?.id
    void g?.member_count
    void g?.my_role
    if (!id) { members = []; return }
    app.members(id).then((m) => { if (app.guild === id) { members = m; membersOf = id } }).catch(() => {})
  })
  $effect(() => { app.guild; panel = ''; err = ''; info = ''; invite = null; memberMenu = null; confirmDel = ''; confirmLeave = false; chEdit = null })

  async function act(fn: () => Promise<unknown>, ok = '') {
    err = ''; info = ''; busy = true
    try { await fn(); info = ok; return true } catch (x) { err = (x as Error).message; return false } finally { busy = false }
  }
  function open(p: Panel) {
    panel = panel === p ? '' : p
    err = ''; info = ''
    if (panel === 'invite' && g) { sentTo = {}; makeInvite() }
    if (panel === 'settings' && g) { rename = g.name; confirmDel = ''; confirmLeave = false; if (isAdmin) app.bans(g.id).then((b) => (bans = b)).catch(() => (bans = [])) }
    if (panel === 'new') { newName = ''; joinCode = ''; preview = null }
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
  async function sendTo(id: string) {
    if (!invite || !g) return
    if (await act(() => app.sendInviteTo(id, invite!.code, g.name))) sentTo[id] = true
  }
  async function newChannel(e: Event) {
    e.preventDefault()
    if (!chName.trim()) return
    if (await act(() => app.createChannel(chName, chKind), 'Salon créé')) chName = ''
  }
  async function saveChannel(e: Event) {
    e.preventDefault()
    if (!chEdit) return
    if (await act(() => app.editChannel(chEdit!.id, { name: chEdit!.name, topic: chEdit!.topic }), 'Salon modifié')) chEdit = null
  }
  const canTarget = (m: Member) => m.user.id !== app.me?.id && m.role !== 'owner' && (isOwner || (isAdmin && m.role === 'member'))
  async function memberAct(kind: 'kick' | 'ban' | 'admin' | 'member' | 'owner', m: Member) {
    if (!g) return
    const id = g.id
    const f = kind === 'kick' ? () => app.kick(id, m.user.id) : kind === 'ban' ? () => app.ban(id, m.user.id) : () => app.setRole(id, m.user.id, kind)
    const label = { kick: 'expulsé', ban: 'banni', admin: 'est admin', member: "n'est plus admin", owner: 'est le nouveau propriétaire' }[kind]
    const n = m.user.display_name
    const q = kind === 'kick' ? { title: `Expulser ${n} ?`, text: 'Il pourra revenir avec une nouvelle invitation.', ok: 'Expulser', danger: true }
      : kind === 'ban' ? { title: `Bannir ${n} ?`, text: 'Il ne pourra plus revenir, même avec une invitation (tu peux le débannir dans les réglages).', ok: 'Bannir', danger: true }
      : kind === 'owner' ? { title: `Donner le serveur à ${n} ?`, text: 'Tu deviendras admin. Tu ne pourras pas reprendre la propriété toi-même.', ok: 'Donner la propriété', danger: true }
      : null
    if (q && !(await ask(q))) return
    if (await act(f, `${m.user.display_name} ${label}`)) { memberMenu = null; members = await app.members(id).catch(() => members) }
  }
</script>

<section class="scr gld" style="display:flex;flex-direction:column;gap:10px;min-height:0">
  <!-- Rangée des serveurs -->
  <nav aria-label="Tes serveurs" class="glist">
    {#each app.guilds as s (s.id)}
      {@const unread = s.channels.some((c) => c.unread > 0)}
      <button class="gicon" class:on={app.guild === s.id} onclick={() => app.pickGuild(s.id)} title={s.name} aria-label="{s.name}{unread ? ', non lu' : ''}" aria-current={app.guild === s.id ? 'true' : undefined} style="--c:{col(s.name)}">
        {ini(s.name)}
        {#if unread && app.guild !== s.id}<span class="gdot"></span>{/if}
      </button>
    {/each}
    <button class="gicon add" class:on={panel === 'new'} onclick={() => open('new')} title="Créer ou rejoindre un serveur" aria-label="Créer ou rejoindre un serveur"><Icon name="plus" sw={2.4} /></button>
  </nav>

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
        <p style="margin:0;font-size:13px;color:var(--muted)">Il commence avec un salon #général et un salon vocal. Tu en es le propriétaire.</p>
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
          <div class="msg" style="display:flex;align-items:center;gap:12px;padding:10px;border-radius:12px;background:var(--bg)">
            <span class="gicon static" style="--c:{col(preview.guild_name)}">{ini(preview.guild_name)}</span>
            <span style="flex:1;min-width:0"><b style="display:block">{preview.guild_name}</b><span style="font-size:12px;color:var(--muted)">{preview.member_count} membre{preview.member_count > 1 ? 's' : ''}</span></span>
            <button class="btn" onclick={join} disabled={busy} style="background:#23854f;color:#fff">{preview.already_member ? 'Ouvrir' : 'Rejoindre'}</button>
          </div>
        {/if}
      </div>
      {#if err}<p role="alert" class="msg" style="grid-column:1/-1;margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
    </div>
  {/if}

  {#if g && panel !== 'new'}
    <!-- En-tête du serveur -->
    <div class="ghead">
      <h1 style="margin:0;font:700 20px 'Space Grotesk',sans-serif;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{g.name}</h1>
      <span style="flex:1"></span>
      <button class="btn" class:on={panel === 'invite'} onclick={() => open('invite')} style="background:var(--accent);color:var(--on-accent)">Inviter</button>
      <button class="nb" class:on={showMembers} onclick={() => (showMembers = !showMembers)} aria-pressed={showMembers} aria-label="Membres" title="Membres" style="font-size:13px">{g.member_count} <span class="hide-sm">membres</span></button>
      <button class="nb" class:on={panel === 'settings'} onclick={() => open('settings')} aria-label="Réglages du serveur" title="Réglages du serveur"><Icon name="gear" /></button>
    </div>

    {#if panel === 'invite'}
      <div class="card flat msg gpanel">
        <h2 style="margin:0;font-size:16px">Inviter dans {g.name}</h2>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span style="font-size:13px;color:var(--muted)">Expire après</span>
          {#each AGES as [v, l] (l)}<button class="seg" class:on={inviteAge === v} onclick={() => { inviteAge = v; makeInvite() }}>{l}</button>{/each}
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <code style="flex:1;min-width:160px;font:700 20px 'JetBrains Mono',monospace;letter-spacing:2px;padding:10px 14px;border-radius:12px;background:var(--bg);border:1px solid var(--border)">{invite?.code ?? '…'}</code>
          <button class="btn" onclick={copyInvite} disabled={!invite} style="background:var(--surface2);color:var(--text)">{copied ? 'Copié !' : 'Copier le code'}</button>
        </div>
        <p style="margin:0;font-size:12px;color:var(--muted)">Ton ami le colle dans Communautés → + → Rejoindre. Ou envoie-le-lui directement :</p>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow:auto">
          {#each app.friends.friends as f (f.id)}
            <div style="display:flex;align-items:center;gap:10px">
              <Avatar name={f.display_name} seed={f.id} size={32} border={0} />
              <span style="flex:1;min-width:0;font-size:14px">{f.display_name} <span style="color:var(--muted);font-size:12px">@{f.username}</span></span>
              <button class="btn" onclick={() => sendTo(f.id)} disabled={!invite || sentTo[f.id] || busy} style="height:36px;background:var(--surface2);color:var(--text)">{sentTo[f.id] ? 'Envoyée' : 'Envoyer'}</button>
            </div>
          {:else}
            <p style="margin:0;font-size:13px;color:var(--muted)">Ajoute des amis dans Contacts pour leur envoyer l'invitation en un clic.</p>
          {/each}
        </div>
        {#if err}<p role="alert" style="margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
        <button class="btn" onclick={() => (panel = '')} style="align-self:flex-end;background:transparent;color:var(--muted)">Fermer</button>
      </div>
    {:else if panel === 'settings'}
      <div class="card flat msg gpanel" style="overflow:auto">
        <h2 style="margin:0;font-size:16px">Réglages de {g.name}</h2>
        {#if isAdmin}
          <form onsubmit={(e) => { e.preventDefault(); act(() => app.renameGuild(g.id, rename), 'Nom enregistré') }} style="display:flex;gap:8px;flex-wrap:wrap">
            <label for="g-ren" class="sr">Nom du serveur</label>
            <input id="g-ren" class="field" bind:value={rename} maxlength="40" style="flex:1;min-width:160px">
            <button class="btn" type="submit" disabled={busy} style="background:var(--accent);color:var(--on-accent)">Renommer</button>
          </form>
          <form onsubmit={newChannel} style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <label for="g-ch" class="sr">Nom du nouveau salon</label>
            <input id="g-ch" class="field" bind:value={chName} maxlength="32" placeholder="Nouveau salon, ex. memes" style="flex:1;min-width:160px">
            <span style="display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px"><button type="button" class="seg" class:on={chKind === 'text'} onclick={() => (chKind = 'text')}># Texte</button><button type="button" class="seg" class:on={chKind === 'voice'} onclick={() => (chKind = 'voice')}>Vocal</button></span>
            <button class="btn" type="submit" disabled={busy || !chName.trim()} style="background:var(--surface2);color:var(--text)">Créer le salon</button>
          </form>
          <p style="margin:0;font-size:12px;color:var(--muted)">Pour modifier ou supprimer un salon, utilise le crayon à côté de son nom.</p>
          {#if bans.length}
            <h3 style="margin:4px 0 0;font-size:14px">Bannis</h3>
            {#each bans as b (b.id)}
              <div style="display:flex;align-items:center;gap:10px"><span style="flex:1">{b.display_name} <span style="color:var(--muted);font-size:12px">@{b.username}</span></span>
                <button class="btn" onclick={async () => { if (await act(() => app.unban(g.id, b.id), 'Bannissement levé')) bans = bans.filter((x) => x.id !== b.id) }} style="height:36px;background:var(--surface2);color:var(--text)">Débannir</button></div>
            {/each}
          {/if}
        {/if}
        <div style="display:flex;gap:8px;flex-wrap:wrap;border-top:1px solid var(--border);padding-top:12px">
          {#if isOwner}
            {#if confirmDel === ''}
              <button class="btn" onclick={() => (confirmDel = ' ')} style="background:var(--surface2);color:var(--danger)">Supprimer le serveur</button>
            {:else}
              <span style="flex-basis:100%;font-size:13px">Tout sera effacé (salons et messages). Tape <b>{g.name}</b> pour confirmer :</span>
              <input class="field" bind:value={confirmDel} aria-label="Nom du serveur pour confirmer" style="flex:1;min-width:160px">
              <button class="btn" disabled={confirmDel.trim() !== g.name || busy} onclick={() => act(() => app.deleteGuild(g.id))} style="background:var(--danger);color:#fff;opacity:{confirmDel.trim() === g.name ? 1 : 0.5}">Supprimer définitivement</button>
              <button class="btn" onclick={() => (confirmDel = '')} style="background:transparent;color:var(--muted)">Annuler</button>
            {/if}
            <p style="flex-basis:100%;margin:0;font-size:12px;color:var(--muted)">Pour partir sans supprimer, nomme d'abord un autre propriétaire dans la liste des membres.</p>
          {:else if confirmLeave}
            <button class="btn" onclick={() => act(() => app.leaveGuild(g.id))} style="background:var(--danger);color:#fff">Oui, quitter {g.name}</button>
            <button class="btn" onclick={() => (confirmLeave = false)} style="background:transparent;color:var(--muted)">Annuler</button>
          {:else}
            <button class="btn" onclick={() => (confirmLeave = true)} style="background:var(--surface2);color:var(--danger)">Quitter le serveur</button>
          {/if}
        </div>
        {#if info}<p role="status" style="margin:0;font-size:13px;color:var(--ok)">{info}</p>{/if}
        {#if err}<p role="alert" style="margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
        <button class="btn" onclick={() => (panel = '')} style="align-self:flex-end;background:transparent;color:var(--muted)">Fermer</button>
      </div>
    {/if}

    <div class="gbody">
      <!-- Salons -->
      <nav class="gchans card flat" aria-label="Salons">
        <span class="gcat">Salons textuels</span>
        {#each textChans as c (c.id)}
          <span class="gchan-row">
            <button class="gchan" class:on={app.chan === c.id} class:unread={c.unread > 0 && app.chan !== c.id} onclick={() => app.pickChannel(c.id)} aria-current={app.chan === c.id ? 'true' : undefined}># {c.name}{#if c.unread > 0 && app.chan !== c.id}<span class="sr">, non lu</span>{/if}</button>
            {#if isAdmin}<button class="gpen" onclick={() => (chEdit = { id: c.id, name: c.name, topic: c.topic })} aria-label="Modifier le salon {c.name}" title="Modifier">✎</button>{/if}
          </span>
        {/each}
        {#if voiceChans.length}
          <span class="gcat">Salons vocaux</span>
          {#each voiceChans as c (c.id)}
            <span class="gchan-row">
              <button class="gchan" class:on={app.callConv === c.id} onclick={() => app.joinCall(c.id)} disabled={app.joining === c.id}
                aria-label="Salon vocal {c.name}{app.inRoom(c.id).length ? `, ${app.inRoom(c.id).length} dedans` : ''}" title={app.callConv === c.id ? 'Tu es dedans' : 'Rejoindre'}>🔊 {c.name}{#if app.joining === c.id}<span class="soon">…</span>{/if}</button>
              {#if isAdmin}<button class="gpen" onclick={() => (chEdit = { id: c.id, name: c.name, topic: c.topic })} aria-label="Modifier le salon {c.name}" title="Modifier">✎</button>{/if}
            </span>
            {#if app.inRoom(c.id).length}
              <span class="vin">
                {#each app.inRoom(c.id) as uid (uid)}
                  <span class="vwho"><Avatar name={app.user(uid)?.display_name ?? '?'} seed={uid} size={20} font={9} border={0} /><span>{app.user(uid)?.display_name ?? '…'}</span></span>
                {/each}
              </span>
            {/if}
          {/each}
        {/if}
      </nav>

      <!-- Salon ouvert -->
      <div class="card flat chat">
        {#if chEdit}
          <form onsubmit={saveChannel} class="msg" style="display:flex;flex-direction:column;gap:8px;padding:12px;border-bottom:1px solid var(--border)">
            <b style="font-size:14px">Modifier le salon</b>
            <input class="field" bind:value={chEdit.name} maxlength="32" aria-label="Nom du salon">
            <input class="field" bind:value={chEdit.topic} maxlength="300" placeholder="Sujet (facultatif)" aria-label="Sujet du salon">
            <span style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn" type="submit" disabled={busy} style="background:var(--accent);color:var(--on-accent)">Enregistrer</button>
              <button class="btn" type="button" onclick={async () => { const e = chEdit; if (!e || !(await ask({ title: `Supprimer #${e.name} ?`, text: 'Tous ses messages seront perdus.', ok: 'Supprimer', danger: true }))) return; if (await act(() => app.deleteChannel(e.id), 'Salon supprimé')) chEdit = null }} style="background:var(--surface2);color:var(--danger)">Supprimer le salon</button>
              <button class="btn" type="button" onclick={() => (chEdit = null)} style="background:transparent;color:var(--muted)">Annuler</button>
            </span>
            {#if err}<p role="alert" style="margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
          </form>
        {/if}
        {#if myVoice}
          <div style="display:flex;align-items:center;gap:8px;padding:8px 14px 0"><span class="live"></span><b style="font-size:14px">🔊 {myVoice.name}</b></div>
          <CallView />
        {/if}
        {#if ch?.conversation_id}
          <div style="display:flex;align-items:baseline;gap:10px;padding:10px 14px;border-bottom:1px solid var(--border);min-width:0">
            <h2 style="margin:0;font:700 17px 'Space Grotesk',sans-serif;white-space:nowrap"># {ch.name}</h2>
            {#if ch.topic}<span style="font-size:13px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{ch.topic}</span>{/if}
            {#if app.cut}<span role="status" style="margin-left:auto;font-size:12px;font-weight:600;color:var(--accent)">Reconnexion…</span>{/if}
          </div>
          <ChatPanel convId={ch.conversation_id} placeholder="Écrire dans #{ch.name}" empty="Bienvenue dans #{ch.name} ! C'est le début du salon." />
        {:else}
          <p style="margin:auto;color:var(--muted);padding:20px;text-align:center">Choisis un salon.</p>
        {/if}
      </div>

      <!-- Membres -->
      {#if showMembers}
        <aside class="gmembers card flat msg" aria-label="Membres">
          <span class="gcat">Membres{membersOf === g.id ? ` · ${members.length}` : ''}</span>
          {#if membersOf !== g.id}<Skeleton kind="rows" n={5} label="Chargement des membres" />{:else}
          {#each members as m (m.user.id)}
            <div style="position:relative">
              <button class="gmem" onclick={() => (memberMenu = memberMenu === m.user.id ? null : m.user.id)} aria-expanded={memberMenu === m.user.id}>
                <Avatar name={m.user.display_name} seed={m.user.id} size={30} border={0} dot={app.online[m.user.id] ? '#5fd08a' : ''} />
                <span style="flex:1;min-width:0;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:{app.online[m.user.id] ? 1 : 0.6}">{m.user.display_name}</span>
                {#if m.role !== 'member'}<span class="grole" class:own={m.role === 'owner'}>{ROLE[m.role]}</span>{/if}
              </button>
              {#if memberMenu === m.user.id}
                <div class="card flat msg" style="margin:4px 0 8px;padding:6px;display:flex;flex-direction:column;gap:2px">
                  <span style="font-size:12px;color:var(--muted);padding:4px 8px">@{m.user.username} · {ROLE[m.role]}</span>
                  {#if m.user.id !== app.me?.id && app.friends.friends.some((f) => f.id === m.user.id)}
                    <button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => app.startConversation([m.user.id])}>Envoyer un message</button>
                  {:else if m.user.id !== app.me?.id && !app.friends.outgoing.some((f) => f.id === m.user.id)}
                    <button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => act(() => app.requestFriend(m.user.username), 'Demande d\'ami envoyée')}>Ajouter en ami</button>
                  {/if}
                  {#if isOwner && m.user.id !== app.me?.id}
                    {#if m.role === 'member'}<button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => memberAct('admin', m)}>Nommer admin</button>
                    {:else if m.role === 'admin'}<button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => memberAct('member', m)}>Retirer admin</button>{/if}
                    <button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => memberAct('owner', m)}>Lui donner la propriété</button>
                  {/if}
                  {#if canTarget(m)}
                    <button class="tab" style="justify-content:flex-start;color:var(--danger)" onclick={() => memberAct('kick', m)}>Expulser</button>
                    <button class="tab" style="justify-content:flex-start;color:var(--danger)" onclick={() => memberAct('ban', m)}>Bannir</button>
                  {/if}
                </div>
              {/if}
            </div>
          {/each}
          {/if}
          {#if info && !panel}<p role="status" style="margin:6px 0 0;font-size:12px;color:var(--ok)">{info}</p>{/if}
          {#if err && !panel}<p role="alert" style="margin:6px 0 0;font-size:12px;color:var(--danger)">{err}</p>{/if}
        </aside>
      {/if}
    </div>
  {/if}
  <Confirm />
</section>

<style>
  .glist{display:flex;gap:10px;overflow-x:auto;padding:4px 2px 6px;flex-shrink:0;scrollbar-width:thin}
  .gicon{position:relative;flex-shrink:0;width:52px;height:52px;border-radius:18px;border:0;cursor:pointer;background:var(--c,var(--surface2));color:#0d0e12;font:700 18px 'Space Grotesk',sans-serif;display:grid;place-items:center;transition:border-radius calc(.3s*var(--spd)) var(--ease),transform calc(.25s*var(--spd)) var(--ease),box-shadow .2s}
  .gicon:hover{border-radius:14px;transform:translateY(-2px)}
  .gicon.on{border-radius:14px;box-shadow:0 0 0 3px var(--bg),0 0 0 5px var(--accent)}
  .gicon.add{background:var(--surface2);color:var(--accent);border:1px dashed var(--muted)}
  .gicon.add.on{background:var(--accent);color:var(--on-accent)}
  .gicon.static{width:44px;height:44px;cursor:default}
  .gdot{position:absolute;top:-2px;right:-2px;width:12px;height:12px;border-radius:50%;background:var(--text);box-shadow:0 0 0 3px var(--bg)}
  .g-new{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:14px;align-content:start}
  .ghead{display:flex;align-items:center;gap:10px;flex-shrink:0;min-width:0}
  .gpanel{padding:14px;display:flex;flex-direction:column;gap:10px;flex-shrink:0;max-height:55%}
  .gbody{flex:1;min-height:0;display:flex;gap:10px}
  .vin{display:flex;flex-direction:column;gap:2px;padding:0 0 4px 22px}
  .vwho{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);min-width:0}
  .vwho span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .gchans{width:210px;flex-shrink:0;padding:10px 8px;display:flex;flex-direction:column;gap:2px;overflow-y:auto}
  .gcat{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);padding:8px 8px 4px}
  .gchan-row{display:flex;align-items:center}
  .gchan{flex:1;min-width:0;text-align:left;height:38px;padding:0 10px;border:0;border-radius:10px;background:transparent;color:var(--muted);font:500 14px Inter,sans-serif;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background .2s,color .2s}
  .gchan:hover:not(:disabled){background:var(--surface2);color:var(--text)}
  .gchan.on{background:var(--surface2);color:var(--text);font-weight:700}
  .gchan.unread{color:var(--text);font-weight:700}
  .gchan:disabled{cursor:not-allowed;opacity:.7}
  .soon{font-size:10px;font-weight:700;padding:2px 6px;border-radius:6px;background:var(--bg);margin-left:4px}
  .gpen{width:30px;height:30px;flex-shrink:0;border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;opacity:.6}
  .gpen:hover{opacity:1;background:var(--surface2)}
  .gmembers{width:230px;flex-shrink:0;padding:10px 8px;overflow-y:auto;display:flex;flex-direction:column;gap:2px}
  .gmem{width:100%;display:flex;align-items:center;gap:10px;height:44px;padding:0 8px;border:0;border-radius:10px;background:transparent;color:var(--text);font:500 14px Inter,sans-serif;cursor:pointer}
  .gmem:hover{background:var(--surface2)}
  .grole{font-size:10px;font-weight:700;padding:2px 6px;border-radius:6px;background:var(--surface2);color:var(--muted)}
  .grole.own{background:var(--accent);color:var(--on-accent)}
  /* Clavier ouvert sur téléphone : on garde la place pour les messages. */
  @media (max-height:520px){ .glist,.gchans{display:none} .ghead{display:none} }
  @media (max-width:760px){
    .gbody{flex-direction:column;position:relative}
    .gchans{width:auto;flex-direction:row;align-items:center;overflow-x:auto;overflow-y:hidden;padding:6px;flex:0 0 auto}
    .gcat{display:none}
    .gchan{flex:0 0 auto;max-width:180px}
    .vin{flex-direction:row;padding:0;flex:0 0 auto}
    .vwho span{display:none}
    .gmembers{position:absolute;inset:0;width:auto;z-index:5;box-shadow:0 20px 40px rgba(0,0,0,.5)}
    .ghead .btn{padding:0 12px}
    .gpanel{max-height:70%}
  }
</style>
