<script lang="ts">
  // Menu d'un membre de serveur (clic sur son nom) : profil, surnom, rôles, modération, vocal.
  // Chaque action n'apparaît que si j'en ai le droit (le serveur revérifie tout).
  import { app } from '../lib/store.svelte'
  import { ask } from '../lib/ui-helpers.svelte'
  import { P, canG, myRank, rankOf, timedOut } from '../lib/perms'
  import type { Guild, Member } from '../lib/api'
  import Icon from './Icon.svelte'

  let { g, m, onclose }: { g: Guild; m: Member; onclose: () => void } = $props()

  type Sub = '' | 'nick' | 'roles' | 'timeout'
  let sub = $state<Sub>('')
  let nick = $state('')
  let busy = $state(false)

  const me = $derived(m.user.id === app.me?.id)
  const isOwner = $derived(g.my_role === 'owner')
  const above = $derived(!me && rankOf(g, m) < myRank(g))
  const friend = $derived(app.friends.friends.some((f) => f.id === m.user.id))
  const pending = $derived(app.friends.outgoing.some((f) => f.id === m.user.id))
  const voiceRoom = $derived(g.channels.find((c) => c.kind === 'voice' && app.inRoom(c.id).includes(m.user.id)))
  const isTimedOut = $derived(timedOut(m.timeout_until, app.now))
  const canNick = $derived(me ? canG(g, P.CHANGE_NICK) || canG(g, P.MANAGE_NICKS) : canG(g, P.MANAGE_NICKS) && above)
  const mr = $derived(myRank(g))
  const assignable = $derived((g.roles ?? []).filter((r) => r.position < mr).sort((a, b) => b.position - a.position))
  const canRoles = $derived(canG(g, P.MANAGE_ROLES) && (me || above) && assignable.length > 0)
  const canTimeout = $derived(canG(g, P.MODERATE) && above && m.role !== 'admin' && m.role !== 'owner')
  const TIMEOUTS: [number, string][] = [[60, '60 secondes'], [300, '5 minutes'], [600, '10 minutes'], [3600, '1 heure'], [86400, '1 jour'], [7 * 86400, '1 semaine']]
  const name = $derived(m.nick || m.user.display_name)

  async function act(f: () => Promise<unknown>, ok: string, close = true) {
    if (busy) return
    busy = true
    try { await f(); app.toast(ok); if (close) onclose() } catch (x) { app.toast((x as Error).message) } finally { busy = false }
  }
  function openNick() { nick = m.nick ?? ''; sub = sub === 'nick' ? '' : 'nick' }
  const saveNick = (e: Event) => { e.preventDefault(); act(() => app.updateMember(g.id, m.user.id, { nick: nick.trim() || null }), nick.trim() ? 'Surnom changé' : 'Surnom retiré') }
  function toggleRole(id: string) {
    const cur = m.roles ?? []
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    act(() => app.updateMember(g.id, m.user.id, { roles: next }), 'Rôles mis à jour', false)
  }
  async function timeout(secs: number, label: string) {
    if (!(await ask({ title: `Exclure ${name} pendant ${label} ?`, text: 'Il pourra lire, mais pas écrire, réagir ni parler en vocal. Il sort du salon vocal.', ok: 'Exclure', danger: true }))) return
    act(() => app.updateMember(g.id, m.user.id, { timeout_secs: secs }), `${name} est exclu pour ${label}`)
  }
  async function kick() {
    if (!(await ask({ title: `Expulser ${name} ?`, text: 'Il pourra revenir avec une nouvelle invitation.', ok: 'Expulser', danger: true }))) return
    act(() => app.kick(g.id, m.user.id).then(() => app.loadMembers(g.id)), `${name} expulsé`)
  }
  async function ban() {
    if (!(await ask({ title: `Bannir ${name} ?`, text: 'Il ne pourra plus revenir, même avec une invitation (débannir : Paramètres du serveur → Bannis).', ok: 'Bannir', danger: true }))) return
    act(() => app.ban(g.id, m.user.id).then(() => app.loadMembers(g.id)), `${name} banni`)
  }
  async function base(role: 'admin' | 'member' | 'owner') {
    if (role === 'owner' && !(await ask({ title: `Donner le serveur à ${name} ?`, text: 'Tu deviendras admin. Tu ne pourras pas reprendre la propriété toi-même.', ok: 'Donner la propriété', danger: true }))) return
    if (role === 'admin' && !(await ask({ title: `Nommer ${name} admin ?`, text: 'Un admin a toutes les permissions, peut gérer tous les rôles et modérer tout le monde sauf toi.', ok: 'Nommer admin' }))) return
    act(() => app.setRole(g.id, m.user.id, role).then(() => app.loadMembers(g.id)), role === 'owner' ? `${name} est le nouveau propriétaire` : role === 'admin' ? `${name} est admin` : `${name} n'est plus admin`)
  }
</script>

<div class="mm" role="menu" aria-label="Actions pour {name}">
  <div class="mh">
    <b>{name}</b>
    <span>@{m.user.username}{#if m.role !== 'member'} · {m.role === 'owner' ? 'Propriétaire' : 'Admin'}{/if}</span>
    {#if m.roles?.length}
      <span class="chips">{#each (g.roles ?? []).filter((r) => m.roles?.includes(r.id)).sort((a, b) => b.position - a.position) as r (r.id)}<span class="chip"><i style="background:{r.color ?? 'var(--muted)'}"></i>{r.name}</span>{/each}</span>
    {/if}
    {#if isTimedOut}<span class="warn"><Icon name="clock" size={13} /> Exclu jusqu'à {new Date(m.timeout_until!).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</span>{/if}
    {#if m.voice_muted}<span class="warn"><Icon name="micoff" size={13} /> Micro coupé par un modérateur</span>{/if}
  </div>
  <button role="menuitem" onclick={(e) => { app.openProfile(m.user.id, e.currentTarget); onclose() }}>Profil</button>
  {#if !me}
    <button role="menuitem" onclick={() => { onclose(); app.openDm(m.user.id) }}>Envoyer un message</button>
    {#if !friend && !app.blockedIds.has(m.user.id)}<button role="menuitem" disabled={pending || busy} onclick={() => act(() => app.requestFriend(m.user.username), 'Demande d\'ami envoyée')}>{pending ? 'Demande d\'ami envoyée' : 'Ajouter en ami'}</button>{/if}
  {/if}
  {#if canNick}
    <button role="menuitem" aria-expanded={sub === 'nick'} onclick={openNick}>{me ? 'Changer mon surnom' : 'Changer le surnom'}</button>
    {#if sub === 'nick'}
      <form class="sub" onsubmit={saveNick}>
        <input class="field" bind:value={nick} maxlength="32" placeholder={m.user.display_name} aria-label="Surnom sur ce serveur">
        <button class="btn" type="submit" disabled={busy}>OK</button>
      </form>
    {/if}
  {/if}
  {#if canRoles}
    <button role="menuitem" aria-expanded={sub === 'roles'} onclick={() => (sub = sub === 'roles' ? '' : 'roles')}>Rôles <Icon name="chev" size={14} /></button>
    {#if sub === 'roles'}
      <div class="sub col">
        {#each assignable as r (r.id)}
          <label class="rk"><input type="checkbox" checked={m.roles?.includes(r.id)} disabled={busy} onchange={() => toggleRole(r.id)}><i style="background:{r.color ?? 'var(--muted)'}"></i>{r.name}</label>
        {/each}
      </div>
    {/if}
  {/if}
  {#if voiceRoom && !me}
    {#if canG(g, P.MUTE_MEMBERS) && above}
      <button role="menuitem" onclick={() => act(() => app.updateMember(g.id, m.user.id, { mute: !m.voice_muted }), m.voice_muted ? 'Micro rétabli' : `Micro de ${name} coupé`)}>{m.voice_muted ? 'Rétablir son micro' : 'Couper son micro (pour tous)'}</button>
    {/if}
    {#if canG(g, P.MOVE_MEMBERS) && above}
      <button role="menuitem" onclick={() => act(() => app.disconnect(g.id, m.user.id), `${name} déconnecté du vocal`)}>Déconnecter du vocal</button>
    {/if}
  {:else if m.voice_muted && canG(g, P.MUTE_MEMBERS) && (me || above)}
    <button role="menuitem" onclick={() => act(() => app.updateMember(g.id, m.user.id, { mute: false }), 'Micro rétabli')}>Rétablir son micro</button>
  {/if}
  {#if canTimeout}
    {#if isTimedOut}
      <button role="menuitem" onclick={() => act(() => app.updateMember(g.id, m.user.id, { timeout_secs: null }), 'Exclusion levée')}>Lever l'exclusion</button>
    {:else}
      <button role="menuitem" class="dg" aria-expanded={sub === 'timeout'} onclick={() => (sub = sub === 'timeout' ? '' : 'timeout')}>Exclure temporairement <Icon name="chev" size={14} /></button>
      {#if sub === 'timeout'}
        <div class="sub col">{#each TIMEOUTS as [s, l] (s)}<button class="tm" onclick={() => timeout(s, l)}>{l}</button>{/each}</div>
      {/if}
    {/if}
  {/if}
  {#if isOwner && !me}
    <hr>
    {#if m.role === 'member'}<button role="menuitem" onclick={() => base('admin')}>Nommer admin</button>
    {:else if m.role === 'admin'}<button role="menuitem" onclick={() => base('member')}>Retirer admin</button>{/if}
    <button role="menuitem" onclick={() => base('owner')}>Lui donner la propriété</button>
  {/if}
  {#if above && (canG(g, P.KICK) || canG(g, P.BAN))}
    <hr>
    {#if canG(g, P.KICK)}<button role="menuitem" class="dg" onclick={kick}>Expulser {name}</button>{/if}
    {#if canG(g, P.BAN)}<button role="menuitem" class="dg" onclick={ban}>Bannir {name}</button>{/if}
  {/if}
  {#if app.prefs.devMode}<button role="menuitem" class="id" onclick={() => navigator.clipboard?.writeText(m.user.id).then(() => app.toast('Identifiant copié'))}>Copier l'identifiant</button>{/if}
</div>

<style>
  .mm{display:flex;flex-direction:column;gap:2px;padding:6px;min-width:220px;max-width:280px}
  .mh{display:flex;flex-direction:column;gap:3px;padding:6px 8px 8px;border-bottom:1px solid var(--border);margin-bottom:4px}
  .mh b{font-size:15px;overflow-wrap:anywhere}
  .mh span{font-size:12px;color:var(--muted)}
  .chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
  .chip{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;background:var(--bg);color:var(--text)!important;font-size:11px!important;font-weight:600}
  .chip i,.rk i{width:10px;height:10px;border-radius:50%;flex-shrink:0}
  .warn{display:flex;align-items:center;gap:5px;color:var(--danger)!important;font-weight:600}
  button{display:flex;align-items:center;justify-content:space-between;gap:6px;min-height:36px;border:0;border-radius:8px;background:transparent;color:var(--text);font:500 14px Inter,sans-serif;text-align:left;padding:0 10px;cursor:pointer}
  button:hover:not(:disabled){background:var(--surface)}
  button:disabled{opacity:.55;cursor:default}
  .dg{color:var(--danger)}
  .dg:hover:not(:disabled){background:var(--danger)!important;color:#fff}
  .id{color:var(--muted);font-size:12px}
  hr{border:0;border-top:1px solid var(--border);margin:4px 2px;width:auto}
  .sub{display:flex;gap:6px;padding:4px 6px 8px}
  .sub.col{flex-direction:column;gap:2px;max-height:220px;overflow:auto}
  .sub .field{height:36px;flex:1;min-width:0}
  .sub .btn{height:36px;background:var(--accent);color:var(--on-accent);justify-content:center}
  .rk{display:flex;align-items:center;gap:8px;min-height:34px;padding:0 6px;border-radius:8px;font-size:14px;cursor:pointer}
  .rk:hover{background:var(--surface)}
  .rk input{accent-color:var(--accent);width:16px;height:16px}
  .tm{min-height:32px;font-size:13px;padding-left:16px}
</style>
