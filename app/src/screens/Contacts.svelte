<script lang="ts">
  import { app } from '../lib/store.svelte'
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

  const others = $derived(app.users.filter((u) => u.id !== app.me?.id))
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
  async function call(ids: string[]) {
    await chat(ids)
    app.joinCall()
  }
</script>

<section class="scr">
  <div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">
    <h1 style="margin:0;font:700 26px 'Space Grotesk',sans-serif">Contacts &amp; appels</h1>
    <p style="margin:0;color:var(--muted);font-size:14px">Coche 1 personne pour une discussion directe, plusieurs pour un groupe</p>
  </div>
  <h2 style="margin:0 0 8px;font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)">Derniers appels</h2>
  <p style="margin:0 0 16px;font-size:13px;color:var(--muted)">L'historique d'appels arrive avec les vrais appels (jalon 3).</p>

  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
    <label for="fz-f" class="sr">Filtrer les contacts</label>
    <input id="fz-f" bind:value={cf} placeholder="Filtrer les contacts…" autocomplete="off" style="height:44px;width:210px;border-radius:12px;border:1px solid var(--field);background:var(--surface);color:var(--text);padding:0 14px;font:14px Inter,sans-serif">
    <div style="display:flex;gap:8px;overflow-x:auto;flex:1;min-width:200px;padding:3px;-webkit-mask-image:linear-gradient(90deg,#000 90%,transparent);mask-image:linear-gradient(90deg,#000 90%,transparent)">
      {#each chips as f (f.id ?? 'all')}
        <button class="pill" class:on={ff === f.id} onclick={() => (ff = f.id)} ondragover={f.id ? over(f.id) : undefined} ondrop={f.id ? drop(f.id) : undefined} style="display:flex;align-items:center;gap:8px;flex-shrink:0">
          <span style="width:10px;height:10px;border-radius:3px;background:{f.color}"></span>{f.name}<span style="opacity:.7">{f.count}</span>
        </button>
      {/each}
    </div>
    <form onsubmit={addFolder} style="display:flex;gap:6px">
      <label for="fz-nf" class="sr">Nom du nouveau dossier</label>
      <input id="fz-nf" bind:value={nf} placeholder="Nouveau dossier" autocomplete="off" style="height:44px;width:160px;border-radius:12px;border:1px solid var(--field);background:var(--surface);color:var(--text);padding:0 14px;font:14px Inter,sans-serif">
      <button class="btn" type="submit" style="background:var(--surface2);color:var(--text)">+ Créer</button>
    </form>
  </div>
  <p style="margin:0 0 12px;font-size:13px;color:var(--muted)">Glisse un contact sur un dossier pour l'y ranger (sur téléphone : coche-le puis « Ranger dans »). Les dossiers sont enregistrés sur cet appareil.</p>
  {#if err}<p role="alert" style="color:#ff8a8a;font-size:13px">{err}</p>{/if}

  <div style="display:flex;flex-direction:column;gap:12px">
    {#each folders as d, i (d.id)}
      <section class="fold sd" class:closed={!d.open} class:drop={dropOn === d.id} ondragover={over(d.id)} ondragleave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) dropOn = null }} ondrop={drop(d.id)} aria-label="Dossier {d.name}" style="animation-delay:{i * 70}ms;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface)">
        <div style="display:flex;align-items:center;gap:10px;padding:6px 8px 6px 14px;flex-wrap:wrap">
          <button onclick={() => toggleFolder(d.id)} aria-expanded={d.open} style="all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;flex:1;min-width:200px;min-height:48px;flex-wrap:wrap">
            <Icon name="chev" size={18} sw={2.4} cls="fchev" />
            <svg class="fic" width="26" height="26" viewBox="0 0 24 24" fill={d.color} stroke={d.color} stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
            <span style="font-size:16px;font-weight:600">{d.name}</span>
            <span style="font-size:13px;color:var(--muted)">{d.m.length} contacts · {d.onlineN} en ligne</span>
          </button>
          {#if d.id !== '_' && d.m.length > 1}
            <button class="btn" onclick={() => call(d.m)} style="background:#23854f;color:#ffffff">Appeler le dossier</button>
          {/if}
          {#if d.id !== '_'}
            <button class="btn" onclick={() => app.removeFolder(d.id)} title="Supprimer le dossier (les contacts reviennent dans « Sans dossier »)" style="background:transparent;color:var(--muted)">Supprimer</button>
          {/if}
        </div>
        <div class="fbody"><div style="overflow:hidden;min-height:0">
          <div class="g-con" style="padding:2px 12px 12px">
            {#each d.shown as id, j (id)}
              {@const p = byId[id]}
              {@const s = sel.includes(id)}
              <div class="card it" class:sel={s} role="listitem" draggable="true" ondragstart={(e) => { dragId = id; e.dataTransfer?.setData('text/plain', id) }} ondragend={() => { dragId = null; dropOn = null }} style="animation-delay:{j * 20}ms;display:flex;align-items:center;height:76px;cursor:grab">
                <button onclick={() => (sel = s ? sel.filter((x) => x !== id) : [...sel, id])} aria-pressed={s} aria-label="Sélectionner {p.display_name}" style="all:unset;cursor:pointer;box-sizing:border-box;flex:1;min-width:0;height:100%;display:flex;align-items:center;gap:12px;padding:0 4px 0 14px">
                  <span class="chk" style="width:22px;height:22px;flex-shrink:0;border-radius:7px;border:2px solid var(--field);display:grid;place-items:center;color:var(--on-accent)"><span style="opacity:{s ? 1 : 0};transition:opacity .2s;display:grid"><Icon name="check" size={14} sw={3.2} /></span></span>
                  <Avatar name={p.display_name} seed={p.id} size={44} font={16} border={0} dot={app.online[id] ? '#5fd08a' : '#6b7080'} />
                  <span style="min-width:0;display:flex;flex-direction:column"><span style="font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{p.display_name}</span><span style="font-size:12px;color:var(--muted)">@{p.username} · {app.online[id] ? 'En ligne' : 'Hors ligne'}</span></span>
                </button>
                <button class="star" onclick={() => (app.favs = { ...app.favs, [id]: !app.favs[id] })} aria-label="Favori {p.display_name}" style="width:44px;height:44px;margin-right:6px;flex-shrink:0;border:0;background:transparent;cursor:pointer;color:{app.favs[id] ? '#ffc94d' : 'var(--muted)'};display:grid;place-items:center">
                  <Icon name="star" size={18} fill={app.favs[id] ? '#ffc94d' : 'none'} />
                </button>
              </div>
            {:else}
              <p style="grid-column:1/-1;margin:0;padding:18px;border:1px dashed var(--border);border-radius:12px;text-align:center;font-size:13px;color:var(--muted)">{d.id === '_' && !others.length ? 'Personne d\'autre pour l\'instant : donne le code d\'invitation à tes potes.' : 'Dossier vide : glisse des contacts ici.'}</p>
            {/each}
          </div>
        </div></div>
      </section>
    {/each}
  </div>

  <div class="bar" class:on={sel.length > 0} style="position:fixed;left:16px;right:16px;bottom:18px;display:flex;justify-content:center;pointer-events:none;z-index:5">
    <div style="pointer-events:auto;display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:var(--surface2);border:1px solid var(--border);border-radius:18px;padding:10px 10px 10px 18px;box-shadow:0 18px 40px rgba(0,0,0,.5)">
      <span style="font-size:14px;font-weight:600">{sel.length} {sel.length > 1 ? 'personnes cochées' : 'personne cochée'}</span>
      {#if app.folders.length}<span style="font-size:13px;color:var(--muted)">Ranger dans</span>{/if}
      {#each app.folders as f (f.id)}
        <button class="pill" onclick={() => { app.moveTo(sel, f.id); sel = [] }} style="display:flex;align-items:center;gap:6px;height:44px"><span style="width:10px;height:10px;border-radius:3px;background:{f.color}"></span>{f.name}</button>
      {/each}
      <button class="btn" onclick={() => (sel = [])} style="background:var(--surface);color:var(--text)">Annuler</button>
      <button class="btn" onclick={() => chat(sel)} style="background:var(--surface);color:var(--text)">{sel.length > 1 ? 'Discussion de groupe' : 'Discuter'}</button>
      <button class="btn" onclick={() => call(sel)} style="background:var(--accent);color:var(--on-accent)">{sel.length > 1 ? 'Appel de groupe' : 'Appel direct'}</button>
    </div>
  </div>
</section>
