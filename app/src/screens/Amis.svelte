<script lang="ts">
  import { copyText } from '../lib/notify'
  import { app } from '../lib/store.svelte'
  import type { SearchHit, User } from '../lib/api'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'
  import { ask, fitY, layer } from '../lib/ui-helpers.svelte'
  import { STATUS } from '../lib/profile'

  // Écran Amis (2e barre) : la gestion des amis façon Discord. Les appels sont sur l'écran Appels.
  type Tab = 'online' | 'all' | 'pending' | 'blocked' | 'add'
  let err = $state('')
  let info = $state('')
  let fq = $state('')
  const tab = $derived(app.friendTab)
  $effect(() => { if (tab !== 'add') localStorage.setItem('fiscord.ftab', tab) })
  function pick(t: Tab) { app.friendTab = t; err = ''; info = ''; menu = null }
  const onlineN = $derived(app.friends.friends.filter((u) => app.online[u.id]).length)
  const pendingN = $derived(app.friends.incoming.length + app.friends.outgoing.length)
  const blocked = $derived(app.friends.blocked ?? [])
  const list = $derived.by(() => {
    const q = fq.trim().toLowerCase().replace(/^@/, '')
    return app.friends.friends
      .filter((u) => (tab === 'all' || app.online[u.id]) && (!q || u.display_name.toLowerCase().includes(q) || u.username.includes(q)))
      .sort((a, b) => Number(!!app.online[b.id]) - Number(!!app.online[a.id]) || a.display_name.localeCompare(b.display_name))
  })

  // --- menu « ⋯ » d'un ami
  let menu = $state<{ id: string; x: number; y: number } | null>(null)
  function openMenu(id: string, e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    menu = menu?.id === id ? null : { id, x: Math.max(8, Math.min(r.right - 210, innerWidth - 218)), y: r.bottom + 6 }
  }
  async function blockUser(id: string, name: string) {
    menu = null
    if (!(await ask({ title: `Bloquer ${name} ?`, text: 'Il ne pourra plus t\'écrire en privé ni t\'appeler, et ses messages seront masqués dans les serveurs. Il sera retiré de tes amis.', ok: 'Bloquer', danger: true }))) return
    await act(() => app.block(id), `${name} est bloqué`)
  }
  async function unfriendOne(id: string, name: string) {
    menu = null
    if (!(await ask({ title: `Retirer ${name} de tes amis ?`, text: 'Vos discussions restent, mais vous ne serez plus amis.', ok: 'Retirer', danger: true }))) return
    await act(() => app.removeFriend(id), `${name} retiré de tes amis`)
  }
  async function talk(id: string) { try { await app.startConversation([id]) } catch (x) { err = (x as Error).message } }
  async function ring(id: string) { try { const c = await app.startConversation([id]); await app.joinCall(c.id) } catch (x) { err = (x as Error).message } }
  function statusLine(u: User) {
    const cs = app.customOf(u.id)
    if (cs?.text || cs?.emoji) return `${cs.emoji ?? ''} ${cs.text ?? ''}`.trim()
    return app.online[u.id] ? STATUS[app.statusOf(u.id)][1] : 'Hors ligne'
  }

  // --- ajout d'amis
  let q = $state('')
  let hits = $state<SearchHit[]>([])
  let searching = $state(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  function onSearch() {
    clearTimeout(timer)
    const v = q.trim()
    if (v.replace(/^@/, '').length < 2) { hits = []; return }
    timer = setTimeout(async () => {
      searching = true
      try { hits = await app.searchUsers(v) } catch (x) { err = (x as Error).message } finally { searching = false }
    }, 250)
  }
  // Quand la liste d'amis change (ex. l'autre accepte), on rafraîchit les résultats affichés.
  $effect(() => { void app.friends; if (q.trim()) onSearch() })
  async function act(fn: () => Promise<unknown>, ok: string) {
    err = ''; info = ''
    try { await fn(); info = ok; if (q) onSearch() } catch (x) { err = (x as Error).message }
  }
  async function addByName(e: Event) {
    e.preventDefault()
    const v = q.trim().replace(/^@/, '')
    if (v) await act(() => app.requestFriend(v), `Demande envoyée à @${v.toLowerCase()}`)
  }
  const REL: Record<string, string> = { friend: 'Déjà ami', outgoing: 'Demande envoyée', blocked: 'Bloqué' }
</script>

<svelte:window onscroll={() => (menu = null)} />

<section class="scr">
  <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px">
    <h1 style="margin:0;font:700 26px 'Space Grotesk',sans-serif;display:flex;align-items:center;gap:10px"><Icon name="users" size={24} />Amis</h1>
    <nav class="ftabs" aria-label="Amis">
      <button class="ftab" class:on={tab === 'online'} aria-current={tab === 'online' ? 'page' : undefined} onclick={() => pick('online')}>En ligne <span class="n">{onlineN}</span></button>
      <button class="ftab" class:on={tab === 'all'} aria-current={tab === 'all' ? 'page' : undefined} onclick={() => pick('all')}>Tous <span class="n">{app.friends.friends.length}</span></button>
      <button class="ftab" class:on={tab === 'pending'} aria-current={tab === 'pending' ? 'page' : undefined} onclick={() => pick('pending')}>En attente{#if app.friends.incoming.length}<span class="badge" style="position:static;display:inline-grid;margin-left:6px">{app.friends.incoming.length}</span>{:else if pendingN}<span class="n">{pendingN}</span>{/if}</button>
      <button class="ftab" class:on={tab === 'blocked'} aria-current={tab === 'blocked' ? 'page' : undefined} onclick={() => pick('blocked')}>Bloqués{#if blocked.length}<span class="n">{blocked.length}</span>{/if}</button>
      <button class="ftab add" class:on={tab === 'add'} aria-current={tab === 'add' ? 'page' : undefined} onclick={() => pick('add')}>Ajouter un ami</button>
    </nav>
  </div>

  {#if info}<p role="status" class="msg" style="margin:0 0 10px;font-size:13px;color:var(--ok)">{info}</p>{/if}
  {#if err}<p role="alert" class="msg" style="margin:0 0 10px;font-size:13px;color:var(--danger)">{err}</p>{/if}

  {#if tab === 'add'}
    <div class="card flat msg" style="padding:18px;display:flex;flex-direction:column;gap:10px">
      <h2 style="margin:0;font-size:17px">Ajouter un ami</h2>
      <p style="margin:0;font-size:13px;color:var(--muted)">Tu peux ajouter quelqu'un avec son pseudo Fiscord. Majuscules ou pas, c'est pareil.</p>
      <form onsubmit={addByName} class="addrow">
        <label for="f-q" class="sr">Pseudo de ton ami</label>
        <input id="f-q" class="field" bind:value={q} oninput={onSearch} placeholder="Son pseudo, ex. @lea" autocomplete="off" autocapitalize="none" spellcheck="false" style="flex:1;min-width:180px">
        <button class="btn" type="submit" disabled={!q.trim()} style="background:var(--accent);color:var(--on-accent);opacity:{q.trim() ? 1 : 0.55}">Envoyer la demande</button>
      </form>
      <p style="margin:0;font-size:12px;color:var(--muted);display:flex;align-items:center;gap:8px;flex-wrap:wrap">Ton pseudo à donner à tes potes : <b style="color:var(--text)">@{app.me?.username}</b>
        <button class="btn" onclick={async () => { if (await copyText('@' + (app.me?.username ?? ''))) app.toast('Pseudo copié') }} style="height:30px;padding:0 10px;font-size:12px;background:var(--surface2);color:var(--text)">Copier</button></p>
      {#if searching}<p style="margin:0;font-size:13px;color:var(--muted)">Recherche…</p>{/if}
      {#each hits as h (h.id)}
        <div class="row it">
          <Avatar name={h.display_name} seed={h.id} id={h.id} size={36} border={0} />
          <button class="who" onclick={(e) => app.openProfile(h.id, e.currentTarget)}><b>{h.display_name}</b><span>@{h.username}</span></button>
          {#if h.relation === 'none'}<button class="btn" onclick={() => act(() => app.requestFriend(h.username), `Demande envoyée à @${h.username}`)} style="background:var(--surface2);color:var(--text)">Ajouter</button>
          {:else if h.relation === 'incoming'}<button class="btn" onclick={() => act(() => app.acceptFriend(h.id), `@${h.username} est ton ami`)} style="background:#23854f;color:#fff">Accepter</button>
          {:else if h.relation === 'blocked'}<span style="font-size:13px;color:var(--muted)">Bloqué</span><button class="btn" onclick={() => act(() => app.unblock(h.id), `@${h.username} débloqué`)} style="background:var(--surface2);color:var(--text)">Débloquer</button>
          {:else}<span style="font-size:13px;color:var(--muted)">{REL[h.relation]}</span>{/if}
        </div>
      {/each}
    </div>
  {:else if tab === 'pending'}
    <div class="card flat" style="padding:14px;display:flex;flex-direction:column;gap:8px">
      <h2 class="sub">Reçues — {app.friends.incoming.length}</h2>
      {#each app.friends.incoming as u, i (u.id)}
        <div class="row it" style="animation-delay:{i * 30}ms">
          <Avatar name={u.display_name} seed={u.id} id={u.id} size={40} border={0} />
          <button class="who" onclick={(e) => app.openProfile(u.id, e.currentTarget)}><b>{u.display_name}</b><span>@{u.username} veut être ton ami</span></button>
          <button class="btn" onclick={() => act(() => app.acceptFriend(u.id), `${u.display_name} est ton ami`)} style="background:#23854f;color:#fff">Accepter</button>
          <button class="btn" onclick={() => act(() => app.removeFriend(u.id), 'Demande refusée')} style="background:var(--surface2);color:var(--text)">Refuser</button>
          <button class="btn" onclick={() => blockUser(u.id, u.display_name)} title="Bloquer" style="background:transparent;color:var(--muted)">Bloquer</button>
        </div>
      {:else}
        <p class="empty">Aucune demande reçue.</p>
      {/each}
      <h2 class="sub" style="margin-top:8px">Envoyées — {app.friends.outgoing.length}</h2>
      {#each app.friends.outgoing as u, i (u.id)}
        <div class="row it" style="animation-delay:{i * 30}ms">
          <Avatar name={u.display_name} seed={u.id} id={u.id} size={40} border={0} />
          <button class="who" onclick={(e) => app.openProfile(u.id, e.currentTarget)}><b>{u.display_name}</b><span>@{u.username} · en attente</span></button>
          <button class="btn" onclick={() => act(() => app.removeFriend(u.id), 'Demande annulée')} style="background:var(--surface2);color:var(--text)">Annuler</button>
        </div>
      {:else}
        <p class="empty">Aucune demande envoyée. <button class="lnk" onclick={() => pick('add')}>Ajouter un ami</button></p>
      {/each}
    </div>
  {:else if tab === 'blocked'}
    <div class="card flat" style="padding:14px;display:flex;flex-direction:column;gap:8px">
      <h2 class="sub">Bloqués — {blocked.length}</h2>
      <p style="margin:0 0 4px;font-size:12px;color:var(--muted)">Ils ne peuvent plus t'écrire en privé, t'appeler ni t'envoyer de demande. Dans les serveurs, leurs messages sont masqués.</p>
      {#each blocked as u, i (u.id)}
        <div class="row it" style="animation-delay:{i * 30}ms">
          <Avatar name={u.display_name} seed={u.id} id={u.id} size={40} border={0} />
          <span class="who" style="cursor:default"><b>{u.display_name}</b><span>@{u.username}</span></span>
          <button class="btn" onclick={() => act(() => app.unblock(u.id), `${u.display_name} débloqué`)} style="background:var(--surface2);color:var(--text)">Débloquer</button>
        </div>
      {:else}
        <p class="empty">Tu n'as bloqué personne.</p>
      {/each}
    </div>
  {:else if !app.friends.friends.length}
    <div class="card flat msg" style="padding:28px;text-align:center;display:flex;flex-direction:column;gap:10px;align-items:center">
      <b style="font-size:16px">Pas encore d'amis</b>
      <p style="margin:0;font-size:13px;color:var(--muted)">Ajoute tes potes avec leur pseudo pour discuter et les appeler.</p>
      <button class="btn" onclick={() => pick('add')} style="background:var(--accent);color:var(--on-accent)">Ajouter un ami</button>
    </div>
  {:else}
    <div class="card flat" style="padding:12px 14px;display:flex;flex-direction:column;gap:6px">
      <label for="f-s" class="sr">Rechercher un ami</label>
      <input id="f-s" class="field" bind:value={fq} placeholder="Rechercher" autocomplete="off" style="background:var(--bg)">
      <h2 class="sub" style="margin-top:8px">{tab === 'online' ? 'En ligne' : 'Tous les amis'} — {list.length}</h2>
      {#each list as u, i (u.id)}
        <div class="frow it" style="animation-delay:{Math.min(i, 12) * 25}ms">
          <button class="who" onclick={(e) => app.openProfile(u.id, e.currentTarget)}>
            <Avatar name={u.display_name} seed={u.id} id={u.id} size={40} border={0} dot={app.online[u.id] ? STATUS[app.statusOf(u.id)][0] : '#6b7080'} />
            <span class="wt"><b>{u.display_name} <small>@{u.username}</small></b><span>{statusLine(u)}</span></span>
          </button>
          <button class="ra" onclick={() => talk(u.id)} aria-label="Écrire à {u.display_name}" title="Message"><Icon name="chat" size={18} /></button>
          <button class="ra dial" onclick={() => ring(u.id)} aria-label="Appeler {u.display_name}" title="Appeler"><Icon name="phone" size={18} /></button>
          <button class="ra" onclick={(e) => openMenu(u.id, e)} aria-label="Plus d'actions pour {u.display_name}" aria-haspopup="menu" aria-expanded={menu?.id === u.id} title="Plus"><Icon name="dots" size={18} /></button>
        </div>
      {:else}
        <p class="empty">{fq ? 'Aucun ami ne correspond.' : `Personne n'est en ligne. Tes ${app.friends.friends.length} amis sont hors ligne pour l'instant.`}{#if !fq}<button class="lnk" onclick={() => pick('all')} style="margin-left:6px">Voir tous mes amis</button>{/if}</p>
      {/each}
    </div>
  {/if}

  {#if menu}
    {@const u = app.friends.friends.find((f) => f.id === menu?.id)}
    {#if u}
      <div class="fmenu card flat" role="menu" style="left:{menu.x}px;top:{menu.y}px" use:layer={{ open: true, close: () => (menu = null) }} use:fitY={menu.id}>
        <button role="menuitem" onclick={(e) => { const id = u.id; menu = null; app.openProfile(id, e.currentTarget) }}>Voir le profil</button>
        <button role="menuitem" onclick={() => { menu = null; talk(u.id) }}>Envoyer un message</button>
        <button role="menuitem" onclick={() => { menu = null; ring(u.id) }}>Appeler</button>
        <hr>
        <button role="menuitem" class="dg" onclick={() => unfriendOne(u.id, u.display_name)}>Retirer l'ami</button>
        <button role="menuitem" class="dg" onclick={() => blockUser(u.id, u.display_name)}>Bloquer</button>
      </div>
    {/if}
  {/if}
</section>

<style>
  .ftabs{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:4px;border-radius:16px;background:var(--surface);border:1px solid var(--border)}
  .ftab{height:36px;padding:0 14px;border:0;border-radius:12px;background:transparent;color:var(--muted);font:600 14px Inter,sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;transition:background calc(.25s*var(--spd)) var(--ease),color .2s,transform calc(.2s*var(--spd)) var(--ease)}
  .ftab:hover{background:var(--surface2);color:var(--text)}
  .ftab.on{background:var(--surface2);color:var(--text)}
  .ftab .n{font-size:12px;opacity:.65;font-weight:700}
  .ftab.add{background:color-mix(in srgb,#23854f 85%,transparent);color:#fff}
  .ftab.add:hover{transform:translateY(-1px)}
  .ftab.add.on{background:transparent;color:#3fbf73;box-shadow:inset 0 0 0 2px #3fbf73}
  .addrow{display:flex;gap:8px;flex-wrap:wrap;padding:6px;border-radius:14px;background:var(--bg);border:1px solid var(--border)}
  .addrow:focus-within{border-color:var(--accent)}
  .addrow .field{border:0;background:transparent}
  .row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 4px;border-top:1px solid var(--border)}
  .row:first-of-type{border-top:0}
  .who{all:unset;cursor:pointer;flex:1;min-width:140px;display:flex;flex-direction:column}
  .who b{font-size:14px}
  .who span{font-size:12px;color:var(--muted)}
  .frow{display:flex;align-items:center;gap:6px;padding:8px 6px;border-top:1px solid var(--border);border-radius:12px;transition:background .2s}
  .frow:hover{background:var(--surface2)}
  .frow .who{flex-direction:row;align-items:center;gap:12px;min-width:0}
  .frow .who .wt{min-width:0;display:flex;flex-direction:column;font-size:14px;color:var(--text)}
  .frow .who .wt > span{font-size:12px;color:var(--muted)}
  .wt b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .wt b small{font-weight:500;color:var(--muted);font-size:12px}
  .wt span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .ra{width:40px;height:40px;flex-shrink:0;border:0;border-radius:50%;background:var(--surface2);color:var(--text);display:grid;place-items:center;cursor:pointer;transition:transform calc(.2s*var(--spd)) var(--ease),background .2s,color .2s}
  .frow:hover .ra{background:var(--bg)}
  .ra:hover{color:var(--accent);transform:scale(1.08)}
  .ra.dial:hover{color:#fff;background:#23854f!important}
  .sub{margin:0;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  .empty{margin:0;padding:14px;border:1px dashed var(--border);border-radius:12px;text-align:center;font-size:13px;color:var(--muted)}
  .lnk{border:0;background:none;color:var(--accent);font:inherit;font-weight:600;cursor:pointer;padding:0}
  .fmenu{position:fixed;z-index:40;min-width:210px;padding:6px;display:flex;flex-direction:column;gap:2px;background:var(--surface2);box-shadow:0 18px 40px rgba(0,0,0,.45);animation:fm calc(.22s*var(--spd)) var(--ease)}
  .fmenu button{height:38px;border:0;border-radius:8px;background:transparent;color:var(--text);font:500 14px Inter,sans-serif;text-align:left;padding:0 10px;cursor:pointer}
  .fmenu button:hover{background:var(--surface)}
  .fmenu .dg{color:var(--danger)}
  .fmenu .dg:hover{background:var(--danger);color:#fff}
  .fmenu hr{border:0;border-top:1px solid var(--border);margin:4px 2px}
  @keyframes fm{from{opacity:0;transform:translateY(-6px) scale(.97)}}
  @media (max-width:560px){ .ftabs{width:100%;flex-wrap:nowrap;overflow-x:auto} .ra:not(.dial){width:36px;height:36px} }
</style>
