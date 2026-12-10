<script lang="ts">
  import { copyText } from '../lib/notify'
  import { app, touch } from '../lib/store.svelte'
  import type { SearchHit } from '../lib/api'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'

  let cf = $state('')
  let nf = $state('')
  let ff = $state<string | null>(null)
  let sel = $state<string[]>([])
  let looseOpen = $state(true)
  let dropOn = $state<string | null>(null)
  let dragId: string | null = null
  let err = $state('')
  let info = $state('')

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

  const others = $derived(app.friends.friends)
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
      .filter((f) => !cq || f.shown.length > 0)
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
  const REL: Record<string, string> = { friend: 'Déjà ami', outgoing: 'Demande envoyée' }
</script>

<section class="scr">
  <div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">
    <h1 style="margin:0;font:700 26px 'Space Grotesk',sans-serif">Contacts &amp; appels</h1>
    <p style="margin:0;color:var(--muted);font-size:14px">Coche 1 ami pour une discussion directe, plusieurs pour un groupe</p>
  </div>

  <div class="card flat" style="padding:14px;margin-bottom:14px;display:flex;flex-direction:column;gap:10px">
    <h2 style="margin:0;font-size:16px">Ajouter un ami</h2>
    <form onsubmit={addByName} style="display:flex;gap:8px;flex-wrap:wrap">
      <label for="f-q" class="sr">Pseudo de ton ami</label>
      <input id="f-q" class="field" bind:value={q} oninput={onSearch} placeholder="Son pseudo, ex. @lea" autocomplete="off" autocapitalize="none" spellcheck="false" style="flex:1;min-width:180px">
      <button class="btn" type="submit" style="background:var(--accent);color:var(--on-accent)">Envoyer la demande</button>
    </form>
    <p style="margin:0;font-size:12px;color:var(--muted);display:flex;align-items:center;gap:8px;flex-wrap:wrap">Ton pseudo à donner à tes potes : <b style="color:var(--text)">@{app.me?.username}</b>
      <button class="btn" onclick={async () => { if (await copyText('@' + (app.me?.username ?? ''))) app.toast('Pseudo copié') }} style="height:30px;padding:0 10px;font-size:12px;background:var(--surface2);color:var(--text)">Copier</button></p>
    {#if searching}<p style="margin:0;font-size:13px;color:var(--muted)">Recherche…</p>{/if}
    {#each hits as h (h.id)}
      <div style="display:flex;align-items:center;gap:10px">
        <Avatar name={h.display_name} seed={h.id} size={36} border={0} />
        <span style="flex:1;min-width:0;display:flex;flex-direction:column"><b style="font-size:14px">{h.display_name}</b><span style="font-size:12px;color:var(--muted)">@{h.username}</span></span>
        {#if h.relation === 'none'}<button class="btn" onclick={() => act(() => app.requestFriend(h.username), `Demande envoyée à @${h.username}`)} style="background:var(--surface2);color:var(--text)">Ajouter</button>
        {:else if h.relation === 'incoming'}<button class="btn" onclick={() => act(() => app.acceptFriend(h.id), `@${h.username} est ton ami`)} style="background:#23854f;color:#fff">Accepter</button>
        {:else}<span style="font-size:13px;color:var(--muted)">{REL[h.relation]}</span>{/if}
      </div>
    {/each}
    {#if info}<p role="status" class="msg" style="margin:0;font-size:13px;color:var(--ok)">{info}</p>{/if}
    {#if err}<p role="alert" class="msg" style="margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}

    {#if app.friends.incoming.length}
      <h3 style="margin:6px 0 0;font-size:14px">Demandes reçues <span class="badge" style="position:static;display:inline-grid;margin-left:4px">{app.friends.incoming.length}</span></h3>
      {#each app.friends.incoming as u (u.id)}
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <Avatar name={u.display_name} seed={u.id} size={36} border={0} />
          <span style="flex:1;min-width:120px;display:flex;flex-direction:column"><b style="font-size:14px">{u.display_name}</b><span style="font-size:12px;color:var(--muted)">@{u.username} veut être ton ami</span></span>
          <button class="btn" onclick={() => act(() => app.acceptFriend(u.id), `${u.display_name} est ton ami`)} style="background:#23854f;color:#fff">Accepter</button>
          <button class="btn" onclick={() => act(() => app.removeFriend(u.id), 'Demande refusée')} style="background:var(--surface2);color:var(--text)">Refuser</button>
        </div>
      {/each}
    {/if}
    {#if app.friends.outgoing.length}
      <h3 style="margin:6px 0 0;font-size:14px;color:var(--muted)">Demandes envoyées</h3>
      {#each app.friends.outgoing as u (u.id)}
        <div style="display:flex;align-items:center;gap:10px">
          <Avatar name={u.display_name} seed={u.id} size={30} border={0} />
          <span style="flex:1;font-size:14px">{u.display_name} <span style="color:var(--muted);font-size:12px">@{u.username} · en attente</span></span>
          <button class="btn" onclick={() => act(() => app.removeFriend(u.id), 'Demande annulée')} style="background:transparent;color:var(--muted)">Annuler</button>
        </div>
      {/each}
    {/if}
  </div>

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
          <div class="g-con" style="padding:2px 12px 12px">
            {#each d.shown as id, j (id)}
              {@const p = byId[id]}
              {@const s = sel.includes(id)}
              <div class="card it" class:sel={s} role="listitem" draggable={!touch} ondragstart={(e) => { dragId = id; e.dataTransfer?.setData('text/plain', id) }} ondragend={() => { dragId = null; dropOn = null }} style="animation-delay:{Math.min(j, 12) * 20}ms;display:flex;align-items:center;height:76px;cursor:{touch ? 'pointer' : 'grab'}">
                <button onclick={() => (sel = s ? sel.filter((x) => x !== id) : [...sel, id])} aria-pressed={s} aria-label="Sélectionner {p.display_name}" style="all:unset;cursor:pointer;box-sizing:border-box;flex:1;min-width:0;height:100%;display:flex;align-items:center;gap:12px;padding:0 4px 0 14px">
                  <span class="chk" style="width:22px;height:22px;flex-shrink:0;border-radius:7px;border:2px solid var(--field);display:grid;place-items:center;color:var(--on-accent)"><span style="opacity:{s ? 1 : 0};transition:opacity .2s;display:grid"><Icon name="check" size={14} sw={3.2} /></span></span>
                  <Avatar name={p.display_name} seed={p.id} size={44} font={16} border={0} dot={app.online[id] ? '#5fd08a' : '#6b7080'} />
                  <span style="min-width:0;display:flex;flex-direction:column"><span style="font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{p.display_name}</span><span style="font-size:12px;color:var(--muted)">@{p.username} · {app.online[id] ? 'En ligne' : 'Hors ligne'}</span></span>
                </button>
                <button class="qa" onclick={() => talk(id)} aria-label="Écrire à {p.display_name}" title="Message"><Icon name="chat" size={18} /></button>
                <button class="qa" onclick={() => ring(id)} aria-label="Appeler {p.display_name}" title="Appeler"><Icon name="phone" size={18} /></button>
                <button class="star" onclick={() => (app.favs = { ...app.favs, [id]: !app.favs[id] })} aria-label="Favori {p.display_name}" aria-pressed={!!app.favs[id]} style="width:44px;height:44px;margin-right:6px;flex-shrink:0;border:0;background:transparent;cursor:pointer;color:{app.favs[id] ? '#e8a400' : 'var(--muted)'};display:grid;place-items:center">
                  <Icon name="star" size={18} fill={app.favs[id] ? '#ffc94d' : 'none'} />
                </button>
              </div>
            {:else}
              <p style="grid-column:1/-1;margin:0;padding:18px;border:1px dashed var(--border);border-radius:12px;text-align:center;font-size:13px;color:var(--muted)">{d.id === '_' && !others.length ? 'Pas encore d\'amis : ajoute-les avec leur pseudo juste au-dessus.' : 'Dossier vide.'}</p>
            {/each}
          </div>
        </div></div>
      </section>
    {/each}
  </div>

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
  .qa{width:40px;height:40px;flex-shrink:0;border:0;border-radius:12px;background:var(--surface2);color:var(--text);display:grid;place-items:center;cursor:pointer;margin-right:4px;transition:transform calc(.2s*var(--spd)) var(--ease),background .2s}
  .qa:hover{background:var(--accent);color:var(--on-accent);transform:scale(1.08)}
</style>
