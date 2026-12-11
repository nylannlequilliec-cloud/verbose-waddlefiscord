<script lang="ts">
  import { app, touch } from '../lib/store.svelte'
  import type { CallLog, User } from '../lib/api'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'

  // Écran Appels : on coche des contacts puis « Appeler » (1 = appel direct, plusieurs = appel de groupe),
  // et une bande « Derniers appels » où un clic rappelle tout de suite.
  let cf = $state('')
  let nf = $state('')
  let ff = $state<string | null>(null)
  let onlyOn = $state(false)
  let sel = $state<string[]>([])
  let looseOpen = $state(true)
  let dropOn = $state<string | null>(null)
  let dragId: string | null = null
  let err = $state('')
  let busy = $state(false)

  // Les appels manqués affichés ici sont « vus » : le badge de la barre disparaît.
  $effect(() => { if (app.calls) app.callsSeen = Date.now() })

  // ---------------------------------------------------------------- derniers appels
  type Row = { c: CallLog; n: number }
  /** Appels consécutifs avec la même discussion regroupés (« ×3 »), comme sur un téléphone. */
  const recent = $derived.by(() => {
    const out: Row[] = []
    for (const c of app.calls ?? []) {
      const last = out[out.length - 1]
      if (last && last.c.conversation_id === c.conversation_id && !!last.c.ended_at === !!c.ended_at && app.isMissed(last.c) === app.isMissed(c)) last.n++
      else out.push({ c, n: 1 })
    }
    return out.slice(0, 30)
  })
  /** Salons vocaux de serveur où il y a des amis en ce moment (« En ce moment » de Discord). */
  const liveChannels = $derived.by(() => {
    const fr = new Set(app.friends.friends.map((u) => u.id))
    return Object.values(app.voiceStates).filter((v) => v.kind === 'channel' && v.user_ids.some((u) => fr.has(u)))
  })
  function peopleOf(c: CallLog): User[] {
    const conv = app.convs.find((x) => x.id === c.conversation_id)
    const ids = conv ? conv.members.map((m) => m.id) : c.participants
    return ids.filter((id) => id !== app.me?.id).map((id) => app.user(id)).filter(Boolean) as User[]
  }
  function nameOf(c: CallLog) {
    const conv = app.convs.find((x) => x.id === c.conversation_id)
    return conv ? app.convName(conv) : peopleOf(c).map((u) => u.display_name).join(', ') || 'Appel'
  }
  /** Sens de l'appel et texte court. */
  function kindOf(c: CallLog): { k: 'live' | 'miss' | 'out' | 'none' | 'in'; t: string } {
    if (!c.ended_at) return { k: 'live', t: 'En cours' }
    if (app.isMissed(c)) return { k: 'miss', t: 'Manqué' }
    const others = c.participants.filter((u) => u !== app.me?.id).length
    if (c.started_by === app.me?.id) return others ? { k: 'out', t: 'Sortant' } : { k: 'none', t: 'Sans réponse' }
    return { k: 'in', t: 'Entrant' }
  }
  function when(iso: string) {
    const d = new Date(iso), now = new Date(app.now)
    const min = Math.round((app.now - d.getTime()) / 60000)
    if (min < 1) return "À l'instant"
    if (min < 60) return `Il y a ${min} min`
    const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    if (d.toDateString() === now.toDateString()) return hm
    const y = new Date(now); y.setDate(now.getDate() - 1)
    if (d.toDateString() === y.toDateString()) return `Hier ${hm}`
    return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ' ' + hm
  }
  function dur(c: CallLog) {
    if (!c.ended_at || c.participants.length < 2) return ''
    const s = Math.round((Date.parse(c.ended_at) - Date.parse(c.started_at)) / 1000)
    if (s < 60) return `${s} s`
    const m = Math.round(s / 60)
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`
  }
  async function back(c: CallLog) {
    err = ''
    try { await app.callBack(c) } catch (x) { err = (x as Error).message }
  }

  // ---------------------------------------------------------------- contacts
  const sortKey = (u: User) => (app.favs[u.id] ? 0 : 2) + (app.online[u.id] ? 0 : 1)
  const others = $derived(app.friends.friends.filter((u) => !onlyOn || app.online[u.id]))
  const byId = $derived(Object.fromEntries(app.friends.friends.map((u) => [u.id, u])))
  const shownIds = $derived(new Set(others.map((u) => u.id)))
  const all = $derived.by(() => {
    const inF = new Set(app.folders.flatMap((f) => f.m))
    return [
      ...app.folders.map((f) => ({ ...f, m: f.m.filter((x) => shownIds.has(x)) })),
      { id: '_', name: 'Sans dossier', color: '#6b7080', open: looseOpen, m: others.map((u) => u.id).filter((x) => !inF.has(x)) },
    ]
  })
  const folders = $derived.by(() => {
    const cq = cf.trim().toLowerCase()
    return all
      .filter((f) => !ff || ff === f.id)
      .map((f) => {
        const shown = f.m
          .filter((x) => !cq || byId[x].display_name.toLowerCase().includes(cq) || byId[x].username.includes(cq))
          .sort((a, b) => sortKey(byId[a]) - sortKey(byId[b]) || byId[a].display_name.localeCompare(byId[b].display_name))
        return { ...f, shown, open: f.open || !!cq, onlineN: f.m.filter((x) => app.online[x]).length }
      })
      .filter((f) => (!cq && !onlyOn) || f.shown.length > 0)
  })
  const chips = $derived([{ id: null as string | null, name: 'Tout', color: 'var(--muted)', count: others.length }, ...all.map((f) => ({ id: f.id as string | null, name: f.name, color: f.color, count: f.m.length }))])
  const onlineN = $derived(app.friends.friends.filter((u) => app.online[u.id]).length)

  function toggle(id: string) { sel = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id] }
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
  /** Un contact = appel direct ; plusieurs = discussion de groupe puis appel. */
  async function callIds(ids: string[]) {
    if (!ids.length || busy) return
    err = ''; busy = true
    try { const c = await app.startConversation(ids); sel = []; await app.joinCall(c.id) } catch (x) { err = (x as Error).message } finally { busy = false }
  }
  async function chat(ids: string[]) {
    err = ''
    try { await app.startConversation(ids); sel = [] } catch (x) { err = (x as Error).message }
  }
  function addFriends() { app.friendTab = 'add'; app.go('ami') }
  const selNames = $derived(sel.map((id) => byId[id]?.display_name).filter(Boolean))
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && sel.length) sel = [] }} />

<section class="scr">
  <div class="head">
    <h1><Icon name="phone" size={24} />Appels</h1>
    <span class="hint">{touch ? 'Touche des contacts puis « Appeler ».' : 'Coche des contacts puis « Appeler » : un seul = appel direct, plusieurs = appel de groupe.'}</span>
  </div>

  <!-- Derniers appels : bande horizontale, un clic rappelle -->
  <section class="recent" aria-label="Derniers appels">
    <h2 class="sub">Derniers appels</h2>
    {#if app.calls === null}
      <div class="band">{#each [0, 1, 2, 3] as i (i)}<div class="rc sk" style="animation-delay:{i * 80}ms"></div>{/each}</div>
    {:else if !recent.length && !liveChannels.length}
      <p class="empty">Aucun appel pour l'instant. Tes appels apparaîtront ici pour rappeler en un clic.</p>
    {:else}
      <div class="band">
        {#each liveChannels as v, i (v.room_id)}
          <button class="rc live it" style="animation-delay:{i * 40}ms" onclick={() => app.joinCall(v.room_id, false)} disabled={app.callConv === v.room_id} aria-label="Rejoindre {app.callName(v.room_id)}">
            <span class="ppl">{#each v.user_ids.slice(0, 3) as u (u)}<span class="pa"><Avatar name={app.user(u)?.display_name ?? '?'} seed={u} id={u} size={34} font={12} border={2} ring="var(--surface)" /></span>{/each}</span>
            <span class="rt"><b>{app.callName(v.room_id)}</b><small class="k live"><i class="dot"></i><span class="kt">{v.user_ids.length} dans le salon</span></small></span>
            <span class="go" aria-hidden="true">{app.callConv === v.room_id ? 'Tu y es' : 'Rejoindre'}</span>
          </button>
        {/each}
        {#each recent as r, i (r.c.id)}
          {@const k = kindOf(r.c)}
          {@const ppl = peopleOf(r.c)}
          {@const here = app.callConv === r.c.conversation_id && app.inCall}
          <button class="rc it" class:miss={k.k === 'miss'} class:live={k.k === 'live'} style="animation-delay:{Math.min(i + liveChannels.length, 10) * 40}ms" onclick={() => back(r.c)} disabled={here || app.joining === r.c.conversation_id}
            aria-label="{k.k === 'live' ? 'Rejoindre' : 'Rappeler'} {nameOf(r.c)} ({k.t}, {when(r.c.started_at)})">
            <span class="ppl">
              {#each ppl.slice(0, 3) as u (u.id)}<span class="pa"><Avatar name={u.display_name} seed={u.id} id={u.id} size={34} font={12} border={2} ring="var(--surface)" dot={app.online[u.id] ? '#5fd08a' : ''} /></span>{/each}
              {#if !ppl.length}<span class="pa"><Avatar name={nameOf(r.c)} seed={r.c.conversation_id} size={34} font={12} border={2} ring="var(--surface)" /></span>{/if}
            </span>
            <span class="rt">
              <b>{nameOf(r.c)}{#if r.n > 1}<span class="cnt">×{r.n}</span>{/if}</b>
              <small class="k {k.k}">
                {#if k.k === 'live'}<i class="dot"></i>{:else}<Icon name={k.k === 'miss' ? 'callmiss' : k.k === 'in' ? 'callin' : 'callout'} size={13} sw={2.4} />{/if}<span class="kt">{k.t} · {when(r.c.started_at)}{#if dur(r.c)} · {dur(r.c)}{/if}</span>
              </small>
            </span>
            <span class="go" aria-hidden="true">{#if here}Tu y es{:else if app.joining === r.c.conversation_id}…{:else}<Icon name="phone" size={18} sw={2.2} />{/if}</span>
          </button>
        {/each}
      </div>
    {/if}
  </section>

  {#if err}<p role="alert" class="msg" style="margin:0 0 10px;font-size:13px;color:var(--danger)">{err}</p>{/if}

  <!-- Contacts à cocher -->
  {#if !app.friends.friends.length}
    <div class="card flat msg" style="padding:28px;text-align:center;display:flex;flex-direction:column;gap:10px;align-items:center">
      <b style="font-size:16px">Personne à appeler pour l'instant</b>
      <p style="margin:0;font-size:13px;color:var(--muted)">Ajoute tes potes avec leur pseudo, ils apparaîtront ici.</p>
      <button class="btn" onclick={addFriends} style="background:var(--accent);color:var(--on-accent)">Ajouter un ami</button>
    </div>
  {:else}
    <div class="tools">
      <h2 class="sub" style="margin-right:4px">Contacts</h2>
      <label for="fz-f" class="sr">Filtrer les contacts</label>
      <input id="fz-f" class="field" bind:value={cf} placeholder="Filtrer…" autocomplete="off" style="width:180px;background:var(--surface)">
      <button class="pill" class:on={onlyOn} aria-pressed={onlyOn} onclick={() => (onlyOn = !onlyOn)} style="display:flex;align-items:center;gap:8px;flex-shrink:0"><span style="width:9px;height:9px;border-radius:50%;background:#5fd08a"></span>En ligne <span style="opacity:.7">{onlineN}</span></button>
      <div class="chips">
        {#each chips as f (f.id ?? 'all')}
          <button class="pill" class:on={ff === f.id} onclick={() => (ff = f.id)} ondragover={f.id ? over(f.id) : undefined} ondrop={f.id ? drop(f.id) : undefined} style="display:flex;align-items:center;gap:8px;flex-shrink:0">
            <span style="width:10px;height:10px;border-radius:3px;background:{f.color}"></span>{f.name}<span style="opacity:.7">{f.count}</span>
          </button>
        {/each}
      </div>
      <form onsubmit={addFolder} style="display:flex;gap:6px">
        <label for="fz-nf" class="sr">Nom du nouveau dossier</label>
        <input id="fz-nf" class="field" bind:value={nf} placeholder="Nouveau dossier" autocomplete="off" style="width:150px;background:var(--surface)">
        <button class="btn" type="submit" style="background:var(--surface2);color:var(--text)">+ Créer</button>
      </form>
    </div>

    <div style="display:flex;flex-direction:column;gap:12px">
      {#each folders as d, i (d.id)}
        <section class="fold sd" class:closed={!d.open} class:drop={dropOn === d.id} ondragover={over(d.id)} ondragleave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) dropOn = null }} ondrop={drop(d.id)} aria-label="Dossier {d.name}" style="animation-delay:{i * 70}ms;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface)">
          <div style="display:flex;align-items:center;gap:10px;padding:6px 8px 6px 14px;flex-wrap:wrap">
            <button onclick={() => toggleFolder(d.id)} aria-expanded={d.open} style="all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;flex:1;min-width:200px;min-height:48px;flex-wrap:wrap">
              <Icon name="chev" size={18} sw={2.4} cls="fchev" />
              <svg class="fic" width="26" height="26" viewBox="0 0 24 24" fill={d.color} stroke={d.color} stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
              <span style="font-size:16px;font-weight:600">{d.name}</span>
              <span style="font-size:13px;color:var(--muted)">{d.m.length} · {d.onlineN} en ligne</span>
            </button>
            {#if d.shown.length > 1}<button class="btn" onclick={() => callIds(d.shown)} title="Appeler tout le dossier ({d.shown.length})" style="background:transparent;color:var(--ok);display:flex;align-items:center;gap:6px"><Icon name="phone" size={16} />Tout appeler</button>{/if}
            {#if d.id !== '_'}
              <button class="btn" onclick={() => app.removeFolder(d.id)} title="Supprimer le dossier (les contacts reviennent dans « Sans dossier »)" style="background:transparent;color:var(--muted)">Supprimer</button>
            {/if}
          </div>
          <div class="fbody"><div style="overflow:hidden;min-height:0">
            <div class="cgrid" role="list">
              {#each d.shown as id, j (id)}
                {@const p = byId[id]}
                {@const s = sel.includes(id)}
                <div class="card it ct" class:sel={s} role="listitem" draggable={!touch} ondragstart={(e) => { dragId = id; e.dataTransfer?.setData('text/plain', id) }} ondragend={() => { dragId = null; dropOn = null }} style="animation-delay:{Math.min(j, 12) * 20}ms;cursor:{touch ? 'pointer' : 'grab'}">
                  <button class="pick" onclick={() => toggle(id)} aria-pressed={s} aria-label="Sélectionner {p.display_name}">
                    <span class="chk"><span style="opacity:{s ? 1 : 0};transition:opacity .2s;display:grid"><Icon name="check" size={14} sw={3.2} /></span></span>
                    <Avatar name={p.display_name} seed={p.id} id={p.id} size={44} font={16} border={0} dot={app.online[id] ? '#5fd08a' : '#6b7080'} />
                    <span class="nm"><b>{p.display_name}</b><small>{app.customOf(id)?.text ? `${app.customOf(id)?.emoji ?? ''} ${app.customOf(id)?.text}` : app.online[id] ? 'En ligne' : 'Hors ligne'}</small></span>
                  </button>
                  <button class="qa dial" onclick={() => callIds([id])} disabled={busy} aria-label="Appeler {p.display_name}" title="Appeler"><Icon name="phone" size={18} /></button>
                  <button class="star" onclick={() => (app.favs = { ...app.favs, [id]: !app.favs[id] })} aria-label="Favori {p.display_name}" aria-pressed={!!app.favs[id]} style="color:{app.favs[id] ? '#e8a400' : 'var(--muted)'}">
                    <Icon name="star" size={18} fill={app.favs[id] ? '#ffc94d' : 'none'} />
                  </button>
                </div>
              {:else}
                <p style="grid-column:1/-1;margin:0;padding:18px;border:1px dashed var(--border);border-radius:12px;text-align:center;font-size:13px;color:var(--muted)">{onlyOn ? 'Personne en ligne dans ce dossier.' : 'Dossier vide.'}</p>
              {/each}
            </div>
          </div></div>
        </section>
      {/each}
    </div>
    <p style="margin:10px 0 0;font-size:12px;color:var(--muted)">{touch ? 'Coche des contacts puis « Ranger dans » pour les mettre dans un dossier.' : 'Glisse un contact sur un dossier (ou sur sa puce) pour l\'y ranger.'} Les dossiers sont enregistrés sur cet appareil. Pour ajouter, accepter ou bloquer des amis : menu Amis dans la 2e barre.</p>
  {/if}

  <!-- Barre de sélection -->
  <div class="bar" class:on={sel.length > 0} style="position:fixed;left:12px;right:12px;bottom:max(14px,env(safe-area-inset-bottom));display:flex;justify-content:center;pointer-events:none;z-index:5">
    <div class="selbar">
      <span class="who">{sel.length === 1 ? selNames[0] : `${sel.length} contacts`}</span>
      <button class="btn callb" onclick={() => callIds(sel)} disabled={busy}><Icon name="phone" size={18} sw={2.2} />{sel.length > 1 ? `Appel de groupe (${sel.length})` : 'Appeler'}</button>
      <button class="btn" onclick={() => chat(sel)} style="background:var(--surface);color:var(--text)">{sel.length > 1 ? 'Groupe' : 'Message'}</button>
      {#if app.folders.length}
        <select class="field" aria-label="Ranger dans un dossier" style="height:44px;width:auto;background:var(--surface)" onchange={(e) => { const v = e.currentTarget.value; if (v) { app.moveTo(sel, v === '_' ? null : v); sel = [] } e.currentTarget.value = '' }}>
          <option value="">Ranger dans…</option>
          {#each app.folders as f (f.id)}<option value={f.id}>{f.name}</option>{/each}
          <option value="_">Sans dossier</option>
        </select>
      {/if}
      <button class="btn" onclick={() => (sel = [])} aria-label="Annuler la sélection" style="background:transparent;color:var(--muted)">✕</button>
    </div>
  </div>
</section>

<style>
  .head{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:12px}
  .head h1{margin:0;font:700 26px 'Space Grotesk',sans-serif;display:flex;align-items:center;gap:10px}
  .head .hint{font-size:13px;color:var(--muted)}
  .sub{margin:0;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  .recent{margin-bottom:16px;display:flex;flex-direction:column;gap:8px}
  .band{display:flex;gap:10px;overflow-x:auto;padding:2px 2px 8px;scrollbar-width:thin;scroll-snap-type:x proximity}
  .rc{flex:0 0 auto;width:290px;height:72px;display:flex;align-items:center;gap:10px;padding:0 10px 0 12px;border:1px solid var(--border);border-radius:16px;background:var(--surface);color:var(--text);text-align:left;cursor:pointer;scroll-snap-align:start;transition:transform calc(.25s*var(--spd)) var(--ease),border-color .2s,background .2s}
  .rc:hover:not(:disabled){transform:translateY(-3px);border-color:color-mix(in srgb,#23854f 60%,var(--border))}
  .rc:active:not(:disabled){transform:scale(.97)}
  .rc:disabled{cursor:default;opacity:.85}
  .rc.sk{cursor:default;border:0}
  .rc.miss{border-color:color-mix(in srgb,var(--danger) 45%,var(--border))}
  .rc.live{border-color:color-mix(in srgb,#3fbf73 60%,var(--border));background:color-mix(in srgb,#23854f 12%,var(--surface))}
  .ppl{display:flex;flex-shrink:0}
  .pa+.pa{margin-left:-14px}
  .rt{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
  .rt b{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .cnt{margin-left:6px;font-size:11px;font-weight:700;color:var(--muted)}
  .k{display:flex;align-items:center;gap:5px;font-size:12px;color:var(--muted);min-width:0}
  .k :global(svg){flex-shrink:0}
  .kt{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .k.miss{color:var(--danger)}
  .k.live,.k.in,.k.out{color:var(--muted)}
  .k.live{color:#3fbf73;font-weight:600}
  .dot{width:8px;height:8px;border-radius:50%;background:#3fbf73;animation:ringp 1.6s infinite;flex-shrink:0}
  .go{flex-shrink:0;min-width:40px;height:40px;padding:0 10px;border-radius:12px;display:grid;place-items:center;background:#23854f;color:#fff;font:700 12px Inter,sans-serif;transition:transform calc(.2s*var(--spd)) var(--ease)}
  .rc:hover:not(:disabled) .go{transform:rotate(-12deg) scale(1.08)}
  .rc:disabled .go{background:var(--surface2);color:var(--ok)}
  .empty{margin:0;padding:14px;border:1px dashed var(--border);border-radius:12px;text-align:center;font-size:13px;color:var(--muted)}
  .tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
  .chips{display:flex;gap:8px;overflow-x:auto;flex:1;min-width:160px;padding:3px}
  .cgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px;padding:2px 12px 12px}
  .ct{display:flex;align-items:center;height:72px;padding-right:6px}
  .pick{all:unset;cursor:pointer;box-sizing:border-box;flex:1;min-width:0;height:100%;display:flex;align-items:center;gap:12px;padding:0 4px 0 14px}
  .chk{width:22px;height:22px;flex-shrink:0;border-radius:7px;border:2px solid var(--field);display:grid;place-items:center;color:var(--on-accent);transition:background .2s,border-color .2s}
  .nm{min-width:0;display:flex;flex-direction:column}
  .nm b{font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .nm small{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .qa{width:42px;height:42px;flex-shrink:0;border:0;border-radius:12px;background:var(--surface2);color:var(--text);display:grid;place-items:center;cursor:pointer;margin-right:2px;transition:transform calc(.2s*var(--spd)) var(--ease),background .2s,color .2s}
  .qa.dial:hover:not(:disabled){background:#23854f;color:#fff;transform:rotate(-12deg) scale(1.08)}
  .star{width:42px;height:42px;flex-shrink:0;border:0;background:transparent;cursor:pointer;display:grid;place-items:center}
  .selbar{pointer-events:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;max-width:100%;background:var(--surface2);border:1px solid var(--border);border-radius:18px;padding:10px 10px 10px 18px;box-shadow:0 18px 40px rgba(0,0,0,.5)}
  .selbar .who{font-size:14px;font-weight:600;max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .callb{background:#23854f;color:#fff;display:flex;align-items:center;gap:8px}
  @media (max-width:760px){
    .head .hint{display:none}
    .rc{width:236px}
    .cgrid{grid-template-columns:1fr;padding:2px 8px 10px}
    .tools .field{flex:1;min-width:0;width:auto!important}
  }
</style>
