<script lang="ts">
  import { copyText } from '../lib/notify'
  import { app, touch } from '../lib/store.svelte'
  import type { SearchHit } from '../lib/api'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'
  import { ask } from '../lib/ui-helpers.svelte'

  let cf = $state('')
  let nf = $state('')
  let ff = $state<string | null>(null)
  let sel = $state<string[]>([])
  let looseOpen = $state(true)
  let dropOn = $state<string | null>(null)
  let dragId: string | null = null
  let err = $state('')
  let info = $state('')

  // --- Onglets façon Discord
  type Tab = 'online' | 'all' | 'pending' | 'blocked' | 'add'
  let tab = $state<Tab>((localStorage.getItem('fiscord.ftab') as Tab) || 'online')
  $effect(() => { if (tab !== 'add') localStorage.setItem('fiscord.ftab', tab) })
  function pick(t: Tab) { tab = t; err = ''; info = ''; menu = null }
  const onlineN = $derived(app.friends.friends.filter((u) => app.online[u.id]).length)
  const pendingN = $derived(app.friends.incoming.length + app.friends.outgoing.length)
  const blocked = $derived(app.friends.blocked ?? [])
  // --- Menu « ⋯ » d'un ami (fenêtre flottante : les dossiers coupent ce qui dépasse)
  let menu = $state<{ id: string; x: number; y: number } | null>(null)
  function openMenu(id: string, e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    menu = menu?.id === id ? null : { id, x: Math.min(r.right, innerWidth - 8), y: r.bottom + 6 }
  }
  function outside(e: PointerEvent) { if (menu && !(e.target as HTMLElement).closest('.fmenu,.more')) menu = null }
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
  /** Appels en cours où il y a au moins un ami (« En ce moment » de Discord). */
  const live = $derived.by(() => {
    const fr = new Set(app.friends.friends.map((u) => u.id))
    return Object.values(app.voiceStates).filter((v) => v.user_ids.some((u) => fr.has(u)))
  })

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

  const others = $derived(tab === 'online' ? app.friends.friends.filter((u) => app.online[u.id]) : app.friends.friends)
  const byId = $derived(Object.fromEntries(others.map((u) => [u.id, u])))
  const favSort = (a: string, b: string) => (app.favs[b] ? 1 : 0) - (app.favs[a] ? 1 : 0)

  const all = $derived.by(() => {
    const inF = new Set(app.folders.flatMap((f) => f.m))
    return [
      ...app.folders.map((f) => ({ ...f, m: f.m.filter((x) => byId[x]) })),
      { id: '_', name: 'Sans dossier', color: '#6b7080', open: looseOpen, m: others.map((u) => u.id).filter((x) => !inF.has(x)) },
    ]
  })
  const folders = $derived.by(() => {
    const cq = cf.trim().toLowerCase()
    return all
      .filter((f) => !ff || ff === f.id)
      .map((f) => {
        const shown = f.m.filter((x) => !cq || byId[x].display_name.toLowerCase().includes(cq) || byId[x].username.includes(cq)).sort(favSort)
        return { ...f, shown, open: f.open || !!cq, onlineN: f.m.filter((x) => app.online[x]).length }
      })
      .filter((f) => (!cq && tab !== 'online') || f.shown.length > 0)
  })
  const chips = $derived([{ id: null as string | null, name: 'Tout', color: 'var(--muted)', count: others.length }, ...all.map((f) => ({ id: f.id as string | null, name: f.name, color: f.color, count: f.m.length }))])

  function toggleFolder(id: string) {
    if (id === '_') looseOpen = !looseOpen
    else app.folders = app.folders.map((g) => (g.id === id ? { ...g, open: !g.open } : g))
  }
  function drop(id: string) {
    return (e: DragEvent) => {
      e.preventDefault()
      if (dragId) app.moveTo([dragId], id === '_' ? null : id)
      dragId = null; dropOn = null
    }
  }
  function over(id: string) { return (e: DragEvent) => { e.preventDefault(); dropOn = id } }
  function addFolder(e: Event) {
    e.preventDefault()
    if (!nf.trim()) return
    app.addFolder(nf.trim(), sel)
    nf = ''; sel = []
  }
  async function chat(ids: string[]) {
    err = ''
    try { await app.startConversation(ids); sel = [] } catch (x) { err = (x as Error).message }
  }
  // Comme Discord : message ou appel direct depuis la fiche d'un ami.
  async function talk(id: string) { try { await app.startConversation([id]) } catch (x) { err = (x as Error).message } }
  async function ring(id: string) { try { const c = await app.startConversation([id]); await app.joinCall(c.id) } catch (x) { err = (x as Error).message } }

  let sure = $state(false)
  $effect(() => { sel; sure = false })
  async function unfriend() {
    // Deux clics : « Retirer » puis « Confirmer » (pas de boîte de dialogue, qui marche mal sur Android).
    if (!sure) { sure = true; return }
    for (const id of sel) await act(() => app.removeFriend(id), 'Retiré de tes amis')
    sel = []
  }
  const REL: Record<string, string> = { friend: 'Déjà ami', outgoing: 'Demande envoyée', blocked: 'Bloqué' }
</script>

<svelte:window onpointerdown={outside} onkeydown={(e) => { if (e.key === 'Escape') menu = null }} onscroll={() => (menu = null)} />

<section class="scr">
  <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px">
    <h1 style="margin:0;font:700 26px 'Space Grotesk',sans-serif;display:flex;align-items:center;gap:10px"><Icon name="user" size={24} />Amis</h1>
    <nav class="ftabs" aria-label="Amis">
      <button class="ftab" class:on={tab === 'online'} aria-current={tab === 'online' ? 'page' : undefined} onclick={() => pick('online')}>En ligne <span class="n">{onlineN}</span></button>
      <button class="ftab" class:on={tab === 'all'} aria-current={tab === 'all' ? 'page' : undefined} onclick={() => pick('all')}>Tous <span class="n">{app.friends.friends.length}</span></button>
      <button class="ftab" class:on={tab === 'pending'} aria-current={tab === 'pending' ? 'page' : undefined} onclick={() => pick('pending')}>En attente{#if app.friends.incoming.length}<span class="badge" style="position:static;display:inline-grid;margin-left:6px">{app.friends.incoming.length}</span>{:else if pendingN}<span class="n">{pendingN}</span>{/if}</button>
      <button class="ftab" class:on={tab === 'blocked'} aria-current={tab === 'blocked' ? 'page' : undefined} onclick={() => pick('blocked')}>Bloqués{#if blocked.length}<span class="n">{blocked.length}</span>{/if}</button>
      <button class="ftab add" class:on={tab === 'add'} aria-current={tab === 'add' ? 'page' : undefined} onclick={() => pick('add')}>Ajouter un ami</button>
    </nav>
  </div>

  {#if tab === 'add'}
  <div class="card flat msg" style="padding:18px;margin-bottom:14px;display:flex;flex-direction:column;gap:10px">
    <h2 style="margin:0;font-size:17px">Ajouter un ami</h2>
    <p style="margin:0;font-size:13px;color:var(--muted)">Tu peux ajouter quelqu'un avec son pseudo Fiscord. Attention aux majuscules : non, on s'en fiche, c'est pareil.</p>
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
  {/if}

  {#if info}<p role="status" class="msg" style="margin:0 0 10px;font-size:13px;color:var(--ok)">{info}</p>{/if}
  {#if err}<p role="alert" class="msg" style="margin:0 0 10px;font-size:13px;color:var(--danger)">{err}</p>{/if}

  {#if tab === 'pending'}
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
  {/if}

  {#if (tab === 'online' || tab === 'all') && live.length}
    <div class="live-band" aria-label="En appel en ce moment">
      {#each live as v, i (v.room_id)}
        <div class="card flat lv it" style="animation-delay:{i * 50}ms">
          <span class="live"></span>
          <span style="min-width:0;flex:1;display:flex;flex-direction:column">
            <b style="font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{app.callName(v.room_id)}</b>
            <span style="display:flex;margin-top:4px">{#each v.user_ids.slice(0, 5) as u (u)}<span style="margin-right:-6px"><Avatar name={app.user(u)?.display_name ?? '?'} seed={u} id={u} size={24} font={10} border={2} ring="var(--surface)" /></span>{/each}{#if v.user_ids.length > 5}<span style="font-size:11px;color:var(--muted);margin-left:10px">+{v.user_ids.length - 5}</span>{/if}</span>
          </span>
          {#if app.callConv !== v.room_id}<button class="btn" onclick={() => app.joinCall(v.room_id, false)} style="height:34px;padding:0 12px;background:#23854f;color:#fff">Rejoindre</button>{:else}<span style="font-size:12px;color:var(--ok);font-weight:600">Tu y es</span>{/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if (tab === 'online' || tab === 'all') && !others.length}
    <div class="card flat msg" style="padding:28px;text-align:center;display:flex;flex-direction:column;gap:10px;align-items:center">
      {#if tab === 'online' && app.friends.friends.length}
        <b style="font-size:16px">Personne n'est en ligne</b>
        <p style="margin:0;font-size:13px;color:var(--muted)">Tes {app.friends.friends.length} amis sont hors ligne pour l'instant.</p>
        <button class="btn" onclick={() => pick('all')} style="background:var(--surface2);color:var(--text)">Voir tous mes amis</button>
      {:else}
        <b style="font-size:16px">Pas encore d'amis</b>
        <p style="margin:0;font-size:13px;color:var(--muted)">Ajoute tes potes avec leur pseudo pour discuter et les appeler.</p>
        <button class="btn" onclick={() => pick('add')} style="background:var(--accent);color:var(--on-accent)">Ajouter un ami</button>
      {/if}
    </div>
  {/if}

  {#if tab === 'online' || tab === 'all'}
  {#if others.length}
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
      <label for="fz-f" class="sr">Filtrer les contacts</label>
      <input id="fz-f" class="field" bind:value={cf} placeholder="Filtrer mes amis…" autocomplete="off" style="width:210px;background:var(--surface)">
      <div style="display:flex;gap:8px;overflow-x:auto;flex:1;min-width:200px;padding:3px">
        {#each chips as f (f.id ?? 'all')}
          <button class="pill" class:on={ff === f.id} onclick={() => (ff = f.id)} ondragover={f.id ? over(f.id) : undefined} ondrop={f.id ? drop(f.id) : undefined} style="display:flex;align-items:center;gap:8px;flex-shrink:0">
            <span style="width:10px;height:10px;border-radius:3px;background:{f.color}"></span>{f.name}<span style="opacity:.7">{f.count}</span>
          </button>
        {/each}
      </div>
      <form onsubmit={addFolder} style="display:flex;gap:6px">
        <label for="fz-nf" class="sr">Nom du nouveau dossier</label>
        <input id="fz-nf" class="field" bind:value={nf} placeholder="Nouveau dossier" autocomplete="off" style="width:160px;background:var(--surface)">
        <button class="btn" type="submit" style="background:var(--surface2);color:var(--text)">+ Créer</button>
      </form>
    </div>
    <p style="margin:0 0 12px;font-size:13px;color:var(--muted)">{touch ? 'Coche des amis puis « Ranger dans » pour les mettre dans un dossier.' : 'Glisse un ami sur un dossier (ou sur sa puce) pour l\'y ranger.'} Les dossiers sont enregistrés sur cet appareil.</p>
  {/if}

  {#if others.length}
  <div style="display:flex;flex-direction:column;gap:12px">
    {#each folders as d, i (d.id)}
      <section class="fold sd" class:closed={!d.open} class:drop={dropOn === d.id} ondragover={over(d.id)} ondragleave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) dropOn = null }} ondrop={drop(d.id)} aria-label="Dossier {d.name}" style="animation-delay:{i * 70}ms;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface)">
        <div style="display:flex;align-items:center;gap:10px;padding:6px 8px 6px 14px;flex-wrap:wrap">
          <button onclick={() => toggleFolder(d.id)} aria-expanded={d.open} style="all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;flex:1;min-width:200px;min-height:48px;flex-wrap:wrap">
            <Icon name="chev" size={18} sw={2.4} cls="fchev" />
            <svg class="fic" width="26" height="26" viewBox="0 0 24 24" fill={d.color} stroke={d.color} stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
            <span style="font-size:16px;font-weight:600">{d.name}</span>
            <span style="font-size:13px;color:var(--muted)">{d.m.length} amis · {d.onlineN} en ligne</span>
          </button>
          {#if d.id !== '_'}
            <button class="btn" onclick={() => app.removeFolder(d.id)} title="Supprimer le dossier (les amis reviennent dans « Sans dossier »)" style="background:transparent;color:var(--muted)">Supprimer</button>
          {/if}
        </div>
        <div class="fbody"><div style="overflow:hidden;min-height:0">
          <div class="g-con fgrid" style="padding:2px 12px 12px">
            {#each d.shown as id, j (id)}
              {@const p = byId[id]}
              {@const s = sel.includes(id)}
              <div class="card it" class:sel={s} role="listitem" draggable={!touch} ondragstart={(e) => { dragId = id; e.dataTransfer?.setData('text/plain', id) }} ondragend={() => { dragId = null; dropOn = null }} style="animation-delay:{Math.min(j, 12) * 20}ms;display:flex;align-items:center;height:76px;cursor:{touch ? 'pointer' : 'grab'}">
                <button onclick={() => (sel = s ? sel.filter((x) => x !== id) : [...sel, id])} aria-pressed={s} aria-label="Sélectionner {p.display_name}" style="all:unset;cursor:pointer;box-sizing:border-box;flex:1;min-width:0;height:100%;display:flex;align-items:center;gap:12px;padding:0 4px 0 14px">
                  <span class="chk" style="width:22px;height:22px;flex-shrink:0;border-radius:7px;border:2px solid var(--field);display:grid;place-items:center;color:var(--on-accent)"><span style="opacity:{s ? 1 : 0};transition:opacity .2s;display:grid"><Icon name="check" size={14} sw={3.2} /></span></span>
                  <Avatar name={p.display_name} seed={p.id} size={44} font={16} border={0} dot={app.online[id] ? '#5fd08a' : '#6b7080'} />
                  <span style="min-width:0;display:flex;flex-direction:column"><span style="font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{p.display_name}</span><span style="font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">@{p.username} · {app.online[id] ? 'En ligne' : 'Hors ligne'}</span></span>
                </button>
                <button class="qa" onclick={() => talk(id)} aria-label="Écrire à {p.display_name}" title="Message"><Icon name="chat" size={18} /></button>
                <button class="qa" onclick={() => ring(id)} aria-label="Appeler {p.display_name}" title="Appeler"><Icon name="phone" size={18} /></button>
                <button class="star" onclick={() => (app.favs = { ...app.favs, [id]: !app.favs[id] })} aria-label="Favori {p.display_name}" aria-pressed={!!app.favs[id]} style="width:44px;height:44px;margin-right:6px;flex-shrink:0;border:0;background:transparent;cursor:pointer;color:{app.favs[id] ? '#e8a400' : 'var(--muted)'};display:grid;place-items:center">
                  <Icon name="star" size={18} fill={app.favs[id] ? '#ffc94d' : 'none'} />
                </button>
                <button class="qa more" onclick={(e) => openMenu(id, e)} aria-label="Plus d'actions pour {p.display_name}" aria-haspopup="menu" aria-expanded={menu?.id === id} title="Plus"><Icon name="dots" size={18} /></button>
              </div>
            {:else}
              <p style="grid-column:1/-1;margin:0;padding:18px;border:1px dashed var(--border);border-radius:12px;text-align:center;font-size:13px;color:var(--muted)">{tab === 'online' ? 'Personne en ligne dans ce dossier.' : 'Dossier vide.'}</p>
            {/each}
          </div>
        </div></div>
      </section>
    {/each}
  </div>
  {/if}
  {/if}

  {#if menu}
    {@const u = app.friends.friends.find((f) => f.id === menu?.id)}
    {#if u}
      <div class="fmenu card flat" role="menu" style="left:{menu.x}px;top:{menu.y}px">
        <button role="menuitem" onclick={(e) => { const id = u.id; menu = null; app.openProfile(id, e.currentTarget) }}>Voir le profil</button>
        <button role="menuitem" onclick={() => { menu = null; talk(u.id) }}>Envoyer un message</button>
        <button role="menuitem" onclick={() => { menu = null; ring(u.id) }}>Appeler</button>
        <hr>
        <button role="menuitem" class="dg" onclick={() => unfriendOne(u.id, u.display_name)}>Retirer l'ami</button>
        <button role="menuitem" class="dg" onclick={() => blockUser(u.id, u.display_name)}>Bloquer</button>
      </div>
    {/if}
  {/if}

  <div class="bar" class:on={sel.length > 0} style="position:fixed;left:12px;right:12px;bottom:max(14px,env(safe-area-inset-bottom));display:flex;justify-content:center;pointer-events:none;z-index:5">
    <div style="pointer-events:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;max-width:100%;background:var(--surface2);border:1px solid var(--border);border-radius:18px;padding:10px 10px 10px 18px;box-shadow:0 18px 40px rgba(0,0,0,.5)">
      <span style="font-size:14px;font-weight:600">{sel.length} {sel.length > 1 ? 'cochés' : 'coché'}</span>
      {#if app.folders.length}
        <select class="field" aria-label="Ranger dans un dossier" style="height:44px;width:auto;background:var(--surface)" onchange={(e) => { const v = e.currentTarget.value; if (v) { app.moveTo(sel, v === '_' ? null : v); sel = [] } e.currentTarget.value = '' }}>
          <option value="">Ranger dans…</option>
          {#each app.folders as f (f.id)}<option value={f.id}>{f.name}</option>{/each}
          <option value="_">Sans dossier</option>
        </select>
      {/if}
      <button class="btn" onclick={() => chat(sel)} style="background:var(--surface);color:var(--text)">{sel.length > 1 ? 'Groupe' : 'Discuter'}</button>
      <button class="btn" onclick={unfriend} style="background:{sure ? '#d93d42' : 'transparent'};color:{sure ? '#fff' : 'var(--muted)'}">{sure ? 'Confirmer le retrait' : 'Retirer'}</button>
      <button class="btn" onclick={() => (sel = [])} aria-label="Annuler la sélection" style="background:transparent;color:var(--muted)">✕</button>
    </div>
  </div>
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
  .sub{margin:0;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  .empty{margin:0;padding:14px;border:1px dashed var(--border);border-radius:12px;text-align:center;font-size:13px;color:var(--muted)}
  .lnk{border:0;background:none;color:var(--accent);font:inherit;font-weight:600;cursor:pointer;padding:0}
  .live-band{display:flex;gap:10px;overflow-x:auto;padding:2px 2px 10px;margin-bottom:6px}
  .lv{display:flex;align-items:center;gap:10px;padding:10px 12px;min-width:240px;max-width:320px;flex-shrink:0}
  .fmenu{position:fixed;z-index:40;transform:translateX(-100%);min-width:200px;padding:6px;display:flex;flex-direction:column;gap:2px;background:var(--surface2);box-shadow:0 18px 40px rgba(0,0,0,.45);animation:fm calc(.22s*var(--spd)) var(--ease)}
  .fmenu button{height:38px;border:0;border-radius:8px;background:transparent;color:var(--text);font:500 14px Inter,sans-serif;text-align:left;padding:0 10px;cursor:pointer}
  .fmenu button:hover{background:var(--surface)}
  .fmenu .dg{color:var(--danger)}
  .fmenu .dg:hover{background:var(--danger);color:#fff}
  .fmenu hr{border:0;border-top:1px solid var(--border);margin:4px 2px}
  @keyframes fm{from{opacity:0;transform:translateX(-100%) translateY(-6px) scale(.97)}}
  @media (max-width:560px){ .ftabs{width:100%;flex-wrap:nowrap;overflow-x:auto} }
  .qa{width:40px;height:40px;flex-shrink:0;border:0;border-radius:12px;background:var(--surface2);color:var(--text);display:grid;place-items:center;cursor:pointer;margin-right:4px;transition:transform calc(.2s*var(--spd)) var(--ease),background .2s}
  .qa:hover{background:var(--accent);color:var(--on-accent);transform:scale(1.08)}
  .fgrid{grid-template-columns:repeat(auto-fill,minmax(400px,1fr))}
  @media(max-width:760px){.fgrid{grid-template-columns:1fr}}
</style>
