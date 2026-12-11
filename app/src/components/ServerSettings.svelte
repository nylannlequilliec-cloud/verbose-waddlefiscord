<script lang="ts">
  // Paramètres d'un serveur en plein écran, façon Discord : vue d'ensemble, rôles, emojis, membres,
  // invitations, bannis, journal. Chaque partie n'apparaît que si on a le droit de la gérer.
  import { app } from '../lib/store.svelte'
  import { P, PERM_GROUPS, canG, guildPerms, has, myRank, rankOf } from '../lib/perms'
  import type { AuditEntry, GuildRole, Invite, Member, User } from '../lib/api'
  import { ask, layer, fitY } from '../lib/ui-helpers.svelte'
  import { ini, col } from '../lib/util'
  import Icon from './Icon.svelte'
  import Avatar from './Avatar.svelte'
  import Skeleton from './Skeleton.svelte'
  import MemberMenu from './MemberMenu.svelte'

  type Sec = 'overview' | 'me' | 'roles' | 'emojis' | 'members' | 'invites' | 'bans' | 'audit'
  const g = $derived(app.guilds.find((x) => x.id === app.guildSettings))
  const mine = $derived(guildPerms(g))
  const isOwner = $derived(g?.my_role === 'owner')
  const isAdminRank = $derived(!!g && myRank(g) >= 1_000_000)
  const SECS = $derived(([
    ['overview', 'Vue d\'ensemble', has(mine, P.MANAGE_GUILD)],
    ['me', 'Mon profil ici', true],
    ['roles', 'Rôles', has(mine, P.MANAGE_ROLES)],
    ['emojis', 'Emojis', has(mine, P.MANAGE_EMOJIS)],
    ['members', 'Membres', true],
    ['invites', 'Invitations', has(mine, P.MANAGE_GUILD)],
    ['bans', 'Bannis', has(mine, P.BAN)],
    ['audit', 'Journal', has(mine, P.VIEW_AUDIT)],
  ] as [Sec, string, boolean][]).filter((s) => s[2]))
  let sec = $state<Sec>('overview')
  $effect(() => { if (g && !SECS.some((s) => s[0] === sec)) sec = SECS[0][0] })
  // Serveur supprimé ou quitté pendant qu'on regarde : on ferme.
  $effect(() => { if (app.guildSettings && !g) app.guildSettings = null })
  const close = () => { app.guildSettings = null }
  let busy = $state(false)
  async function act(f: () => Promise<unknown>, ok = '') {
    if (busy) return false
    busy = true
    try { await f(); if (ok) app.toast(ok); return true } catch (x) { app.toast((x as Error).message); return false } finally { busy = false }
  }
  const members = $derived(g ? app.guildMembers[g.id] : undefined)
  $effect(() => { if (g && (sec === 'members' || sec === 'roles') && !app.guildMembers[g.id]) app.loadMembers(g.id) })

  // ---------- images (icône carrée 512 px, bannière 1920 px de large), en WebP sauf les GIF animés
  async function shrink(f: File, kind: 'icon' | 'banner' | 'emoji'): Promise<Blob> {
    if (f.type === 'image/gif') return f
    const bmp = await createImageBitmap(f)
    try {
      let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height, w: number, h: number
      if (kind === 'banner') { const s = Math.min(1, 1920 / sw); w = Math.round(sw * s); h = Math.round(sh * s) }
      else {
        const side = Math.min(sw, sh)
        if (kind === 'icon') { sx = (sw - side) / 2; sy = (sh - side) / 2; sw = sh = side }
        const max = kind === 'icon' ? 512 : 128
        const s = Math.min(1, max / Math.max(sw, sh))
        w = Math.round(sw * s); h = Math.round(sh * s)
      }
      const c = document.createElement('canvas')
      c.width = w; c.height = h
      c.getContext('2d')?.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h)
      const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/webp', 0.9))
      return out && out.type === 'image/webp' ? out : f
    } finally { bmp.close() }
  }
  async function setImage(kind: 'icon' | 'banner', e: Event) {
    const input = e.currentTarget as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (!g || !f) return
    const id = g.id
    await act(async () => {
      const up = (await app.uploadImage(await shrink(f, kind), kind + '.webp')).id
      await app.updateGuild(id, kind === 'icon' ? { icon_id: up } : { banner_id: up })
    }, kind === 'icon' ? 'Icône changée' : 'Bannière changée')
  }

  // ---------- vue d'ensemble
  let oName = $state('')
  let oDesc = $state('')
  $effect(() => { if (g) { oName = g.name; oDesc = g.description ?? '' } })
  const oDirty = $derived(!!g && (oName.trim() !== g.name || oDesc.trim() !== (g.description ?? '')))
  function saveOverview(e: Event) {
    e.preventDefault()
    if (!g || !oName.trim()) return
    act(() => app.updateGuild(g.id, { name: oName.trim(), description: oDesc.trim() }), 'Serveur enregistré')
  }

  // ---------- mon surnom
  let myNick = $state('')
  $effect(() => { if (g) myNick = g.nick ?? '' })
  const canMyNick = $derived(has(mine, P.CHANGE_NICK) || has(mine, P.MANAGE_NICKS))

  // ---------- rôles
  const roles = $derived([...(g?.roles ?? [])].sort((a, b) => b.position - a.position))
  let rSel = $state<string>('everyone')
  type Draft = { name: string; color: string | null; perms: number; hoist: boolean; mentionable: boolean }
  let draft = $state<Draft | null>(null)
  const role = $derived(roles.find((r) => r.id === rSel))
  const original = $derived<Draft | null>(rSel === 'everyone' ? (g ? { name: '@everyone', color: null, perms: g.everyone_perms ?? 0, hoist: false, mentionable: false } : null)
    : role ? { name: role.name, color: role.color, perms: role.perms, hoist: role.hoist, mentionable: role.mentionable } : null)
  $effect(() => { draft = original ? { ...original } : null })
  const rDirty = $derived(!!draft && !!original && JSON.stringify(draft) !== JSON.stringify(original))
  const rEditable = $derived(!!g && (rSel === 'everyone' || (!!role && role.position < myRank(g))))
  const COLORS = ['#ff6b4a', '#e8a400', '#3fbf73', '#1abc9c', '#3b9cff', '#5865f2', '#e91e63', '#f47fff', '#9aa0aa', '#ffffff']
  const roleCount = (id: string) => members?.filter((m) => m.roles?.includes(id)).length ?? 0
  async function newRole() {
    if (!g) return
    const id = g.id
    await act(async () => { const r = await app.createRole(id, { name: 'nouveau rôle' }); rSel = r.id }, 'Rôle créé')
  }
  function saveRole() {
    if (!g || !draft || !rDirty) return
    const d = draft
    if (rSel === 'everyone') return act(() => app.updateGuild(g.id, { everyone_perms: d.perms }), 'Permissions de @everyone enregistrées')
    return act(() => app.updateRole(rSel, { name: d.name.trim(), color: d.color, perms: d.perms, hoist: d.hoist, mentionable: d.mentionable }), 'Rôle enregistré')
  }
  async function delRole() {
    if (!role) return
    const r = role
    if (!(await ask({ title: `Supprimer le rôle ${r.name} ?`, text: `${roleCount(r.id)} membre(s) le perdront.`, ok: 'Supprimer', danger: true }))) return
    if (await act(() => app.deleteRole(r.id), 'Rôle supprimé')) rSel = 'everyone'
  }
  function togglePerm(bit: number) { if (draft) draft.perms = draft.perms & bit ? draft.perms & ~bit : draft.perms | bit }
  /** On ne peut donner que les permissions qu'on a soi-même (sauf admin). */
  const grantable = (bit: number) => has(mine, P.ADMIN) || (mine & bit) === bit
  function move(r: GuildRole, dir: 1 | -1) {
    if (!g) return
    const asc = [...roles].reverse()
    const i = asc.findIndex((x) => x.id === r.id)
    const j = i + dir
    if (j < 0 || j >= asc.length) return
    ;[asc[i], asc[j]] = [asc[j], asc[i]]
    act(() => app.orderRoles(g.id, asc.map((x) => x.id)))
  }
  let dragRole: string | null = null
  function dropRole(target: GuildRole) {
    if (!g || !dragRole || dragRole === target.id) return
    const asc = [...roles].reverse().filter((x) => x.id !== dragRole)
    const at = asc.findIndex((x) => x.id === target.id)
    const moved = roles.find((x) => x.id === dragRole)!
    asc.splice(at + 1, 0, moved)
    dragRole = null
    act(() => app.orderRoles(g.id, asc.map((x) => x.id)))
  }
  let addTo = $state('')
  function setRoleOn(m: Member, on: boolean) {
    if (!g || !role) return
    const cur = m.roles ?? []
    const next = on ? [...new Set([...cur, role.id])] : cur.filter((x) => x !== role.id)
    act(() => app.updateMember(g.id, m.user.id, { roles: next }), on ? `${m.nick || m.user.display_name} a le rôle ${role.name}` : 'Rôle retiré')
  }

  // ---------- emojis
  let eName = $state('')
  let eFile = $state<File | null>(null)
  let eRen = $state<{ id: string; name: string } | null>(null)
  const emojis = $derived(g?.emojis ?? [])
  function pickEmoji(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0] ?? null
    eFile = f
    if (f && !eName) eName = f.name.replace(/\.[^.]+$/, '').normalize('NFD').replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').slice(0, 32)
  }
  async function addEmoji(e: Event) {
    e.preventDefault()
    if (!g || !eFile || !eName.trim()) return
    const f = eFile
    const small = await shrink(f, 'emoji').catch(() => f)
    if (small.size > 512 * 1024) return app.toast('Image trop lourde : 512 Ko maximum')
    const file = new File([small], eName.trim() + (small.type === 'image/webp' ? '.webp' : '.' + (f.name.split('.').pop() ?? 'png')), { type: small.type || f.type })
    if (await act(() => app.createEmoji(g.id, eName.trim(), file), `:${eName.trim()}: ajouté`)) { eName = ''; eFile = null }
  }

  // ---------- membres
  let mq = $state('')
  let menu = $state<{ id: string; x: number; y: number } | null>(null)
  const shownMembers = $derived.by(() => {
    const q = mq.trim().toLowerCase()
    const list = members ?? []
    return (q ? list.filter((m) => (m.nick ?? '').toLowerCase().includes(q) || m.user.display_name.toLowerCase().includes(q) || m.user.username.includes(q)) : list)
      .slice().sort((a, b) => (g ? rankOf(g, b) - rankOf(g, a) : 0) || (a.nick || a.user.display_name).localeCompare(b.nick || b.user.display_name))
  })
  function openMenu(id: string, e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    menu = menu?.id === id ? null : { id, x: Math.max(8, Math.min(r.left, innerWidth - 300)), y: Math.min(r.bottom + 4, innerHeight - 360) }
  }

  // ---------- invitations, bannis, journal
  let invites = $state<Invite[] | null>(null)
  let bans = $state<User[] | null>(null)
  let audit = $state<AuditEntry[] | null>(null)
  $effect(() => {
    const id = g?.id
    if (!id) return
    if (sec === 'invites') app.invites(id).then((x) => (invites = x)).catch((x) => { invites = []; app.toast((x as Error).message) })
    if (sec === 'bans') app.bans(id).then((x) => (bans = x)).catch((x) => { bans = []; app.toast((x as Error).message) })
    if (sec === 'audit') app.auditLog(id).then((x) => (audit = x)).catch((x) => { audit = []; app.toast((x as Error).message) })
  })
  const nameOf = (id: string | null) => (id ? app.nameIn(g?.id, id) : 'Quelqu\'un')
  const when = (iso: string) => {
    const d = (Date.now() - Date.parse(iso)) / 1000
    if (d < 60) return 'à l\'instant'
    if (d < 3600) return `il y a ${Math.floor(d / 60)} min`
    if (d < 86400) return `il y a ${Math.floor(d / 3600)} h`
    return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  }
  const AUDIT: Record<string, [string, string]> = {
    guild_create: ['a créé le serveur', 'plus'], guild_update: ['a modifié le serveur', 'edit'],
    channel_create: ['a créé le salon', 'hash'], channel_update: ['a modifié le salon', 'hash'], channel_delete: ['a supprimé le salon', 'trash'],
    channel_order: ['a réorganisé les salons', 'list'], channel_perms: ['a changé les permissions de', 'lock'], channel_perms_reset: ['a retiré des permissions spéciales de', 'lock'],
    role_create: ['a créé le rôle', 'shield'], role_update: ['a modifié le rôle', 'shield'], role_delete: ['a supprimé le rôle', 'trash'], role_order: ['a réordonné les rôles', 'list'],
    member_join: ['a rejoint le serveur', 'user'], member_kick: ['a expulsé', 'logout'], member_ban: ['a banni', 'x'], member_unban: ['a débanni', 'check'],
    member_base_role: ['a changé le rang de', 'shield'], member_nick: ['a changé le surnom de', 'edit'], member_roles: ['a changé les rôles de', 'shield'],
    member_timeout: ['a exclu temporairement', 'clock'], member_timeout_end: ['a levé l\'exclusion de', 'clock'],
    member_mute: ['a coupé le micro de', 'micoff'], member_unmute: ['a rétabli le micro de', 'mic'], member_disconnect: ['a déconnecté du vocal', 'hangup'],
    invite_create: ['a créé l\'invitation', 'plus'], invite_delete: ['a révoqué l\'invitation', 'trash'],
    emoji_create: ['a ajouté l\'emoji', 'smile'], emoji_update: ['a renommé l\'emoji', 'smile'], emoji_delete: ['a supprimé l\'emoji', 'trash'],
    message_pin: ['a épinglé un message dans', 'pin'], message_unpin: ['a désépinglé un message dans', 'pin'],
  }
  function auditDetail(a: AuditEntry): string {
    const d = a.details ?? {}
    if (a.action === 'member_roles') {
      const add = (d.added as string[] | undefined) ?? [], rem = (d.removed as string[] | undefined) ?? []
      return [add.length ? '+ ' + add.join(', ') : '', rem.length ? '− ' + rem.join(', ') : ''].filter(Boolean).join('  ')
    }
    if (a.action === 'member_nick') return d.nick ? `→ ${d.nick}` : '(retiré)'
    if (a.action === 'member_timeout' && d.until) return `jusqu'à ${new Date(d.until as string).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
    if (a.action === 'member_base_role' && d.role) return `→ ${d.role === 'admin' ? 'admin' : d.role === 'owner' ? 'propriétaire' : 'membre'}`
    if (a.action === 'guild_update') return Object.keys(d).map((k) => ({ name: 'nom', description: 'description', icon: 'icône', banner: 'bannière', everyone_perms: 'permissions @everyone' }[k] ?? k)).join(', ')
    return ''
  }

  // ---------- quitter / supprimer
  let confirmDel = $state('')
  async function leave() {
    if (!g) return
    const gg = g
    if (!(await ask({ title: `Quitter ${gg.name} ?`, text: 'Tu pourras revenir seulement avec une nouvelle invitation.', ok: 'Quitter', danger: true }))) return
    if (await act(() => app.leaveGuild(gg.id))) close()
  }
</script>

{#if g}
<div class="gs" role="dialog" aria-modal="true" aria-label="Paramètres de {g.name}" use:layer={{ open: true, close }}>
  <div class="shd">
    <span class="gi" style="--c:{col(g.name)}">{#if g.icon_url}<img src={app.fileUrl(g.icon_url)} alt="">{:else}{ini(g.name)}{/if}</span>
    <div style="min-width:0;flex:1">
      <h1>{g.name}</h1>
      <span class="sub">Paramètres du serveur</span>
    </div>
    <button class="x" onclick={close} aria-label="Fermer les paramètres (Échap)" title="Fermer (Échap)"><Icon name="x" size={20} sw={2.4} /><span>ÉCHAP</span></button>
  </div>
  <nav class="tabs" aria-label="Sections">
    {#each SECS as [id, label] (id)}
      <button class="tb" class:on={sec === id} aria-current={sec === id ? 'page' : undefined} onclick={() => { sec = id; menu = null }}>{label}</button>
    {/each}
    <span style="flex:1"></span>
    {#if isOwner}<button class="tb dg" class:on={!!confirmDel} onclick={() => { confirmDel = ' ' }}>Supprimer le serveur</button>
    {:else}<button class="tb dg" onclick={leave}>Quitter le serveur</button>{/if}
  </nav>

  <div class="body">
    {#if confirmDel}
      <div class="card flat box danger msg">
        <h2>Supprimer {g.name}</h2>
        <p>Tout sera effacé : salons, messages, rôles, emojis. On ne peut pas revenir en arrière. Tape <b>{g.name}</b> pour confirmer.</p>
        <div class="rowf">
          <input class="field" bind:value={confirmDel} aria-label="Nom du serveur pour confirmer">
          <button class="btn" disabled={confirmDel.trim() !== g.name || busy} onclick={async () => { const id = g.id; if (await act(() => app.deleteGuild(id), 'Serveur supprimé')) close() }} style="background:var(--danger);color:#fff;opacity:{confirmDel.trim() === g.name ? 1 : 0.5}">Supprimer définitivement</button>
          <button class="btn ghost" onclick={() => (confirmDel = '')}>Annuler</button>
        </div>
        <p class="hint">Pour partir sans supprimer : Membres → donne la propriété à quelqu'un, puis quitte.</p>
      </div>
    {/if}

    {#key sec}
    <div class="sec msg">
    {#if sec === 'overview'}
      <div class="ov">
        <div class="card flat box">
          <h2>Icône</h2>
          <div class="rowf">
            <span class="gi big" style="--c:{col(g.name)}">{#if g.icon_url}<img src={app.fileUrl(g.icon_url)} alt="">{:else}{ini(g.name)}{/if}</span>
            <div style="display:flex;flex-direction:column;gap:8px">
              <label class="btn file"><input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" onchange={(e) => setImage('icon', e)} hidden>Changer l'icône</label>
              {#if g.icon_url}<button class="btn ghost" disabled={busy} onclick={() => act(() => app.updateGuild(g.id, { icon_id: null }), 'Icône retirée')}>Retirer</button>{/if}
              <span class="hint">Carrée, 512 px conseillés. Les GIF restent animés.</span>
            </div>
          </div>
          <h2 style="margin-top:14px">Bannière</h2>
          <div class="bn" style="background:{g.banner_url ? `center/cover url(${app.fileUrl(g.banner_url)})` : `linear-gradient(135deg,${col(g.name)},color-mix(in srgb,${col(g.name)} 30%,#0d0e12))`}"></div>
          <div class="rowf">
            <label class="btn file"><input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" onchange={(e) => setImage('banner', e)} hidden>Changer la bannière</label>
            {#if g.banner_url}<button class="btn ghost" disabled={busy} onclick={() => act(() => app.updateGuild(g.id, { banner_id: null }), 'Bannière retirée')}>Retirer</button>{/if}
          </div>
        </div>
        <form class="card flat box" onsubmit={saveOverview}>
          <h2>Nom et description</h2>
          <label class="lb" for="gs-n">Nom du serveur</label>
          <input id="gs-n" class="field" bind:value={oName} maxlength="40">
          <label class="lb" for="gs-d">Description <span class="hint">({oDesc.length}/300) : visible sur les invitations</span></label>
          <textarea id="gs-d" class="field ta" bind:value={oDesc} maxlength="300" rows="4" placeholder="De quoi parle ce serveur ?"></textarea>
          <div class="rowf"><button class="btn acc" type="submit" disabled={!oDirty || busy || !oName.trim()}>Enregistrer</button>{#if oDirty}<button class="btn ghost" type="button" onclick={() => { oName = g.name; oDesc = g.description ?? '' }}>Annuler</button>{/if}</div>
          <h2 style="margin-top:14px">Aperçu de l'invitation</h2>
          <div class="inv">
            <div class="bn sm" style="background:{g.banner_url ? `center/cover url(${app.fileUrl(g.banner_url)})` : `linear-gradient(135deg,${col(g.name)},color-mix(in srgb,${col(g.name)} 30%,#0d0e12))`}"></div>
            <div class="rowf" style="padding:0 12px 12px;margin-top:-22px">
              <span class="gi" style="--c:{col(g.name)};box-shadow:0 0 0 4px var(--surface)">{#if g.icon_url}<img src={app.fileUrl(g.icon_url)} alt="">{:else}{ini(g.name)}{/if}</span>
              <span style="min-width:0;padding-top:20px"><b style="display:block">{oName || g.name}</b><span class="hint">{g.member_count} membre{g.member_count > 1 ? 's' : ''}</span></span>
            </div>
            {#if oDesc.trim()}<p style="margin:0;padding:0 12px 12px;font-size:13px;white-space:pre-line">{oDesc}</p>{/if}
          </div>
        </form>
      </div>

    {:else if sec === 'me'}
      <div class="card flat box" style="max-width:560px">
        <h2>Mon profil sur {g.name}</h2>
        <p class="hint">Ton surnom ne s'affiche que dans ce serveur.</p>
        {#if canMyNick}
          <form class="rowf" onsubmit={(e) => { e.preventDefault(); const n = myNick.trim(); act(() => app.updateMember(g.id, app.me!.id, { nick: n || null }).then(() => app.loadGuilds()), n ? 'Surnom enregistré' : 'Surnom retiré') }}>
            <input class="field" bind:value={myNick} maxlength="32" placeholder={app.me?.display_name} aria-label="Mon surnom" style="flex:1;min-width:180px">
            <button class="btn acc" type="submit" disabled={busy || myNick.trim() === (g.nick ?? '')}>Enregistrer</button>
          </form>
        {:else}<p class="hint">Les surnoms sont désactivés pour toi sur ce serveur.</p>{/if}
        {#if g.my_roles?.length}
          <h2 style="margin-top:12px">Mes rôles</h2>
          <div class="chips">{#each roles.filter((r) => g.my_roles?.includes(r.id)) as r (r.id)}<span class="chip"><i style="background:{r.color ?? 'var(--muted)'}"></i>{r.name}</span>{/each}</div>
        {/if}
      </div>

    {:else if sec === 'roles'}
      <div class="roles">
        <div class="card flat box rl">
          <div class="rowf" style="justify-content:space-between"><h2>Rôles</h2><button class="btn acc sm" onclick={newRole} disabled={busy}><Icon name="plus" size={16} />Créer</button></div>
          <p class="hint">Le rôle le plus haut l'emporte. {isAdminRank ? 'Glisse pour réordonner.' : 'Seuls les admins réordonnent.'}</p>
          {#each roles as r, i (r.id)}
            <div class="rr" class:on={rSel === r.id} role="listitem" draggable={isAdminRank} ondragstart={() => (dragRole = r.id)} ondragover={(e) => e.preventDefault()} ondrop={() => dropRole(r)}>
              {#if isAdminRank}<span class="grip" aria-hidden="true"><Icon name="grip" size={14} /></span>{/if}
              <button class="rb" onclick={() => (rSel = r.id)}><i style="background:{r.color ?? 'var(--muted)'}"></i><span>{r.name}</span>{#if !members}<span class="hint">…</span>{:else}<span class="hint">{roleCount(r.id)}</span>{/if}</button>
              {#if isAdminRank}
                <button class="ar" disabled={i === 0 || busy} onclick={() => move(r, 1)} aria-label="Monter {r.name}">▲</button>
                <button class="ar" disabled={i === roles.length - 1 || busy} onclick={() => move(r, -1)} aria-label="Descendre {r.name}">▼</button>
              {/if}
            </div>
          {/each}
          <div class="rr" class:on={rSel === 'everyone'}><button class="rb" onclick={() => (rSel = 'everyone')}><i style="background:var(--muted)"></i><span>@everyone</span><span class="hint">tous</span></button></div>
        </div>
        {#if draft}
          <div class="card flat box re">
            <div class="rowf" style="justify-content:space-between">
              <h2>{rSel === 'everyone' ? '@everyone : permissions de base' : `Modifier ${role?.name}`}</h2>
              {#if rSel !== 'everyone' && rEditable}<button class="btn ghost dgt sm" onclick={delRole} disabled={busy}><Icon name="trash" size={15} />Supprimer</button>{/if}
            </div>
            {#if !rEditable}<p class="warnp"><Icon name="lock" size={14} /> Ce rôle est égal ou plus haut que le tien : tu ne peux pas le modifier.</p>{/if}
            <fieldset disabled={!rEditable || busy}>
              {#if rSel !== 'everyone'}
                <label class="lb" for="gs-rn">Nom du rôle</label>
                <input id="gs-rn" class="field" bind:value={draft.name} maxlength="32">
                <span class="lb">Couleur</span>
                <div class="sw">
                  <button type="button" class="c none" class:on={!draft.color} onclick={() => draft && (draft.color = null)} aria-label="Pas de couleur" title="Pas de couleur">∅</button>
                  {#each COLORS as c (c)}<button type="button" class="c" class:on={draft.color === c} style="background:{c}" onclick={() => draft && (draft.color = c)} aria-label="Couleur {c}"></button>{/each}
                  <label class="c pick" title="Autre couleur" style="background:{draft.color ?? 'var(--surface2)'}"><input type="color" value={draft.color ?? '#ff6b4a'} oninput={(e) => draft && (draft.color = e.currentTarget.value)}>＋</label>
                </div>
                <label class="tg"><input type="checkbox" bind:checked={draft.hoist}><span><b>Afficher à part</b><span class="hint">Les membres de ce rôle ont leur propre groupe dans la liste des membres.</span></span></label>
                <label class="tg"><input type="checkbox" bind:checked={draft.mentionable}><span><b>Mentionnable</b><span class="hint">Tout le monde peut écrire @{draft.name || 'rôle'} pour prévenir ses membres.</span></span></label>
              {/if}
              {#each PERM_GROUPS as grp (grp.title)}
                {#if !(rSel === 'everyone' && grp.title === 'Avancé')}
                  <h3>{grp.title}</h3>
                  {#each grp.perms as p (p.bit)}
                    <label class="tg" class:off={!grantable(p.bit)} title={grantable(p.bit) ? '' : 'Tu ne peux pas donner une permission que tu n\'as pas'}>
                      <input type="checkbox" checked={(draft.perms & p.bit) === p.bit} disabled={!grantable(p.bit)} onchange={() => togglePerm(p.bit)}>
                      <span><b>{p.name}</b>{#if p.hint}<span class="hint">{p.hint}</span>{/if}</span>
                    </label>
                  {/each}
                {/if}
              {/each}
            </fieldset>
            {#if role && members}
              <h3>Membres avec ce rôle — {roleCount(role.id)}</h3>
              <div class="chips">
                {#each members.filter((m) => m.roles?.includes(role.id)) as m (m.user.id)}
                  <span class="chip">{m.nick || m.user.display_name}{#if rEditable}<button class="cx" onclick={() => setRoleOn(m, false)} aria-label="Retirer le rôle à {m.user.display_name}">✕</button>{/if}</span>
                {/each}
              </div>
              {#if rEditable}
                <div class="rowf">
                  <select class="field" bind:value={addTo} aria-label="Membre à qui donner le rôle" style="flex:1;min-width:160px">
                    <option value="">Ajouter un membre…</option>
                    {#each members.filter((m) => !m.roles?.includes(role.id)) as m (m.user.id)}<option value={m.user.id}>{m.nick || m.user.display_name} (@{m.user.username})</option>{/each}
                  </select>
                  <button class="btn" disabled={!addTo || busy} onclick={() => { const m = members?.find((x) => x.user.id === addTo); if (m) { setRoleOn(m, true); addTo = '' } }}>Ajouter</button>
                </div>
              {/if}
            {/if}
            {#if rDirty}
              <div class="save msg"><span>Modifications non enregistrées</span><button class="btn ghost" onclick={() => (draft = original ? { ...original } : null)}>Annuler</button><button class="btn acc" onclick={saveRole} disabled={busy || (rSel !== 'everyone' && !draft.name.trim())}>Enregistrer</button></div>
            {/if}
          </div>
        {/if}
      </div>

    {:else if sec === 'emojis'}
      <div class="card flat box">
        <h2>Emojis du serveur <span class="hint">{emojis.length}/100</span></h2>
        <p class="hint">Utilisables par tous les membres dans les messages et les réactions, partout dans Fiscord. PNG, GIF, WebP, 512 Ko max. Nom : lettres, chiffres et _.</p>
        <form class="rowf" onsubmit={addEmoji}>
          <label class="btn file">{eFile ? eFile.name : 'Choisir une image'}<input type="file" accept="image/png,image/gif,image/webp,image/jpeg" onchange={pickEmoji} hidden></label>
          <input class="field" bind:value={eName} maxlength="32" placeholder="nom_de_l_emoji" aria-label="Nom de l'emoji" style="width:200px">
          <button class="btn acc" type="submit" disabled={!eFile || !eName.trim() || busy}>Ajouter</button>
        </form>
        <div class="emg">
          {#each emojis as e (e.id)}
            <div class="emc it">
              <img src={app.fileUrl(e.url)} alt=":{e.name}:" loading="lazy">
              {#if eRen?.id === e.id}
                <form onsubmit={(ev) => { ev.preventDefault(); const r = eRen; if (r) act(() => app.renameEmoji(r.id, r.name), 'Emoji renommé').then((ok) => { if (ok) eRen = null }) }} style="display:flex;gap:4px;flex:1;min-width:0">
                  <input class="field" bind:value={eRen.name} maxlength="32" aria-label="Nouveau nom" style="height:32px;min-width:0;flex:1">
                  <button class="btn sm acc" type="submit">OK</button>
                </form>
              {:else}
                <button class="en" onclick={() => (eRen = { id: e.id, name: e.name })} title="Renommer">:{e.name}:</button>
                <button class="ar" onclick={async () => { if (await ask({ title: `Supprimer :${e.name}: ?`, text: 'Il disparaîtra des messages et des réactions.', ok: 'Supprimer', danger: true })) act(() => app.deleteEmoji(e.id), 'Emoji supprimé') }} aria-label="Supprimer :{e.name}:"><Icon name="trash" size={15} /></button>
              {/if}
            </div>
          {:else}
            <p class="hint">Pas encore d'emoji. Ajoutes-en un : il sera dispo pour tout le monde ici.</p>
          {/each}
        </div>
      </div>

    {:else if sec === 'members'}
      <div class="card flat box">
        <div class="rowf" style="justify-content:space-between"><h2>Membres <span class="hint">{members?.length ?? g.member_count}</span></h2>
          <input class="field" bind:value={mq} placeholder="Chercher un membre…" aria-label="Chercher un membre" style="width:240px"></div>
        {#if !members}<Skeleton kind="rows" n={6} label="Chargement des membres" />{:else}
          <div class="ml">
            {#each shownMembers as m (m.user.id)}
              <div class="mr">
                <Avatar name={m.user.display_name} seed={m.user.id} id={m.user.id} size={36} border={0} dot={app.online[m.user.id] ? '#5fd08a' : ''} />
                <span class="mn"><b style="color:{app.colorIn(g.id, m.user.id) ?? 'var(--text)'}">{m.nick || m.user.display_name}{#if m.user.id === g.owner_id} 👑{/if}</b><span class="hint">@{m.user.username}{#if m.joined_at} · arrivé le {new Date(m.joined_at).toLocaleDateString('fr-FR')}{/if}</span></span>
                <span class="chips rc">
                  {#if m.role === 'admin'}<span class="chip"><i style="background:var(--accent)"></i>Admin</span>{/if}
                  {#each roles.filter((r) => m.roles?.includes(r.id)) as r (r.id)}<span class="chip"><i style="background:{r.color ?? 'var(--muted)'}"></i>{r.name}</span>{/each}
                </span>
                <button class="ar" onclick={(e) => openMenu(m.user.id, e)} aria-label="Actions pour {m.user.display_name}" aria-expanded={menu?.id === m.user.id}><Icon name="dots" size={18} /></button>
              </div>
            {:else}<p class="hint">Personne ne correspond.</p>{/each}
          </div>
        {/if}
      </div>

    {:else if sec === 'invites'}
      <div class="card flat box">
        <h2>Invitations actives</h2>
        {#if invites === null}<Skeleton kind="rows" n={3} />{:else}
          {#each invites as v (v.code)}
            <div class="mr">
              <code class="code">{v.code}</code>
              <span class="mn"><span>Par {nameOf(v.created_by)}</span><span class="hint">{v.uses}{v.max_uses ? `/${v.max_uses}` : ''} utilisation{v.uses > 1 ? 's' : ''} · {v.expires_at ? `expire ${new Date(v.expires_at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'n\'expire jamais'}</span></span>
              <button class="btn ghost dgt sm" disabled={busy} onclick={() => act(() => app.revokeInvite(v.code), 'Invitation révoquée').then((ok) => { if (ok) invites = invites?.filter((x) => x.code !== v.code) ?? null })}>Révoquer</button>
            </div>
          {:else}<p class="hint">Aucune invitation active. Crée-en une avec le bouton « Inviter » du serveur.</p>{/each}
        {/if}
      </div>

    {:else if sec === 'bans'}
      <div class="card flat box">
        <h2>Bannis</h2>
        {#if bans === null}<Skeleton kind="rows" n={3} />{:else}
          {#each bans as b (b.id)}
            <div class="mr">
              <Avatar name={b.display_name} seed={b.id} id={b.id} size={36} border={0} />
              <span class="mn"><b>{b.display_name}</b><span class="hint">@{b.username}</span></span>
              <button class="btn sm" disabled={busy} onclick={() => act(() => app.unban(g.id, b.id), 'Bannissement levé').then((ok) => { if (ok) bans = bans?.filter((x) => x.id !== b.id) ?? null })}>Débannir</button>
            </div>
          {:else}<p class="hint">Personne n'est banni. Tant mieux.</p>{/each}
        {/if}
      </div>

    {:else if sec === 'audit'}
      <div class="card flat box">
        <h2>Journal du serveur</h2>
        <p class="hint">Les 100 dernières actions de gestion et de modération.</p>
        {#if audit === null}<Skeleton kind="rows" n={6} />{:else}
          {#each audit as a, i (a.id)}
            {@const t = AUDIT[a.action] ?? [a.action, 'list']}
            <div class="ar-row it" style="animation-delay:{Math.min(i, 15) * 20}ms">
              <span class="ai"><Icon name={t[1]} size={16} /></span>
              <span class="mn"><span><b>{nameOf(a.actor_id)}</b> {t[0]} {#if a.target_name && a.action !== 'member_join'}<b>{a.action.startsWith('channel') && !a.action.endsWith('order') ? '#' : ''}{a.target_name}</b>{/if} {#if auditDetail(a)}<span class="hint">{auditDetail(a)}</span>{/if}</span><span class="hint">{when(a.created_at)}</span></span>
            </div>
          {:else}<p class="hint">Rien pour l'instant.</p>{/each}
        {/if}
      </div>
    {/if}
    </div>
    {/key}
  </div>

  {#if menu && members}
    {@const m = members.find((x) => x.user.id === menu?.id)}
    {#if m}
      <div class="pop card flat" style="left:{menu.x}px;top:{menu.y}px" use:layer={{ open: true, close: () => (menu = null) }} use:fitY={menu.id}>
        <MemberMenu {g} {m} onclose={() => (menu = null)} />
      </div>
    {/if}
  {/if}
</div>
{/if}

<style>
  .gs{position:fixed;inset:0;z-index:30;background:var(--bg);display:flex;flex-direction:column;animation:gsIn calc(.4s*var(--spd)) var(--ease)}
  @keyframes gsIn{from{opacity:0;transform:scale(1.03)}}
  .shd{display:flex;align-items:center;gap:14px;padding:max(14px,env(safe-area-inset-top)) 20px 10px;max-width:1100px;width:100%;margin:0 auto}
  .shd h1{margin:0;font:700 22px 'Space Grotesk',sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sub{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;font-weight:700}
  .x{display:flex;flex-direction:column;align-items:center;gap:2px;border:0;background:none;color:var(--muted);cursor:pointer;font:700 10px Inter,sans-serif}
  .x :global(svg){width:38px;height:38px;padding:8px;border-radius:50%;border:2px solid var(--border);transition:transform calc(.3s*var(--spd)) var(--ease),border-color .2s,color .2s}
  .x:hover{color:var(--text)}
  .x:hover :global(svg){transform:rotate(90deg);border-color:var(--text)}
  .gi{flex-shrink:0;width:48px;height:48px;border-radius:16px;background:var(--c);color:#0d0e12;display:grid;place-items:center;font:700 18px 'Space Grotesk',sans-serif;overflow:hidden}
  .gi img{width:100%;height:100%;object-fit:cover}
  .gi.big{width:96px;height:96px;border-radius:28px;font-size:34px}
  .tabs{display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;padding:4px;margin:0 auto 10px;max-width:1100px;width:calc(100% - 40px);background:var(--surface);border:1px solid var(--border);border-radius:16px;flex-shrink:0}
  .tb{flex-shrink:0;height:38px;padding:0 14px;border:0;border-radius:12px;background:transparent;color:var(--muted);font:600 14px Inter,sans-serif;cursor:pointer;white-space:nowrap;transition:background calc(.25s*var(--spd)) var(--ease),color .2s}
  .tb:hover{color:var(--text);background:var(--surface2)}
  .tb.on{background:var(--accent);color:var(--on-accent)}
  .tb.dg{color:var(--danger)}
  .tb.dg:hover{background:var(--danger);color:#fff}
  .body{flex:1;min-height:0;overflow:auto;padding:0 20px calc(30px + env(safe-area-inset-bottom))}
  .body > *{max-width:1100px;margin-left:auto;margin-right:auto}
  .sec{display:flex;flex-direction:column;gap:14px}
  .box{padding:18px;display:flex;flex-direction:column;gap:10px;min-width:0}
  .box.danger{border-color:var(--danger);margin-bottom:14px}
  h2{margin:0;font-size:16px;display:flex;align-items:center;gap:8px}
  h3{margin:12px 0 2px;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  p{margin:0}
  .hint{font-size:12px;color:var(--muted);font-weight:400}
  .lb{font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-top:4px}
  .rowf{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;background:var(--surface2);color:var(--text)}
  .btn.acc{background:var(--accent);color:var(--on-accent)}
  .btn.ghost{background:transparent;color:var(--muted)}
  .btn.dgt{color:var(--danger)}
  .btn.sm{height:34px;padding:0 12px;font-size:13px}
  .btn:disabled{opacity:.5;cursor:default}
  .file{cursor:pointer}
  .ta{height:auto;padding:10px 12px;resize:vertical;font:inherit;line-height:1.45}
  .ov{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(380px,100%),1fr));gap:14px;align-items:start}
  .bn{height:120px;border-radius:14px;border:1px solid var(--border)}
  .bn.sm{height:70px;border-radius:12px 12px 0 0;border:0}
  .inv{border:1px solid var(--border);border-radius:14px;background:var(--surface2);overflow:hidden}
  .roles{display:grid;grid-template-columns:280px minmax(0,1fr);gap:14px;align-items:start}
  .rl{position:sticky;top:0}
  .rr{display:flex;align-items:center;gap:2px;border-radius:10px;transition:background .2s}
  .rr.on{background:var(--surface2)}
  .grip{color:var(--muted);cursor:grab;display:grid;padding-left:4px;opacity:.6}
  .rb{flex:1;min-width:0;display:flex;align-items:center;gap:10px;height:40px;padding:0 8px;border:0;background:transparent;color:var(--text);font:600 14px Inter,sans-serif;cursor:pointer;text-align:left}
  .rb span:first-of-type{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .rb i,.chip i{width:12px;height:12px;border-radius:50%;flex-shrink:0}
  .ar{width:32px;height:32px;flex-shrink:0;border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;display:grid;place-items:center;font-size:10px}
  .ar:hover:not(:disabled){background:var(--surface);color:var(--text)}
  .ar:disabled{opacity:.3;cursor:default}
  fieldset{border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:8px;min-width:0}
  fieldset:disabled{opacity:.7}
  .sw{display:flex;gap:8px;flex-wrap:wrap}
  .c{width:34px;height:34px;border-radius:10px;border:2px solid transparent;cursor:pointer;display:grid;place-items:center;color:var(--muted);font-weight:700;transition:transform calc(.2s*var(--spd)) var(--ease)}
  .c:hover{transform:scale(1.1)}
  .c.on{border-color:var(--text);box-shadow:0 0 0 2px var(--bg) inset}
  .c.none{background:var(--surface2)}
  .c.pick{position:relative;overflow:hidden;color:#0d0e12;background-blend-mode:normal}
  .c.pick input{position:absolute;inset:0;opacity:0;cursor:pointer}
  .tg{display:flex;align-items:flex-start;gap:12px;padding:8px 6px;border-radius:10px;cursor:pointer}
  .tg:hover{background:var(--surface2)}
  .tg.off{opacity:.55;cursor:not-allowed}
  .tg input{flex-shrink:0;width:38px;height:22px;margin-top:2px;appearance:none;border-radius:999px;background:var(--field);position:relative;cursor:inherit;transition:background .25s}
  .tg input::after{content:'';position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform calc(.3s*var(--spd)) var(--ease)}
  .tg input:checked{background:#3fbf73}
  .tg input:checked::after{transform:translateX(16px)}
  .tg > span{display:flex;flex-direction:column;gap:2px;min-width:0}
  .tg b{font-size:14px}
  .warnp{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--danger);font-weight:600}
  .chips{display:flex;flex-wrap:wrap;gap:6px}
  .chip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;background:var(--surface2);font-size:12px;font-weight:600}
  .cx{border:0;background:none;color:var(--muted);cursor:pointer;padding:0 0 0 2px;font-size:11px}
  .cx:hover{color:var(--danger)}
  .save{position:sticky;bottom:0;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;margin-top:8px;border-radius:14px;background:var(--surface2);box-shadow:0 10px 30px rgba(0,0,0,.4)}
  .save span{flex:1;font-weight:600;font-size:14px}
  .emg{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px}
  .emc{display:flex;align-items:center;gap:10px;padding:8px;border-radius:12px;background:var(--surface2)}
  .emc img{width:36px;height:36px;object-fit:contain;flex-shrink:0}
  .en{flex:1;min-width:0;border:0;background:none;color:var(--text);font:600 13px 'JetBrains Mono',monospace;text-align:left;cursor:text;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ml{display:flex;flex-direction:column}
  .mr,.ar-row{display:flex;align-items:center;gap:12px;padding:8px 4px;border-top:1px solid var(--border)}
  .mr:first-child,.ar-row:first-of-type{border-top:0}
  .mn{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;font-size:14px}
  .mn b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .rc{flex:0 1 auto;justify-content:flex-end;max-width:45%}
  .code{font:700 14px 'JetBrains Mono',monospace;letter-spacing:1px;padding:6px 10px;border-radius:10px;background:var(--bg);border:1px solid var(--border)}
  .ai{width:34px;height:34px;flex-shrink:0;border-radius:10px;background:var(--surface2);display:grid;place-items:center;color:var(--muted)}
  .pop{position:fixed;z-index:35;background:var(--surface2);box-shadow:0 18px 40px rgba(0,0,0,.5);max-height:calc(100vh - 20px);overflow:auto;animation:popIn calc(.22s*var(--spd)) var(--ease)}
  @keyframes popIn{from{opacity:0;transform:translateY(-6px) scale(.97)}}
  @media (max-width:760px){
    .roles{grid-template-columns:1fr}
    .rl{position:static}
    .rc{display:none}
    .shd{padding-left:14px;padding-right:14px}
    .body{padding:0 12px 30px}
    .tabs{width:calc(100% - 24px)}
  }
</style>
