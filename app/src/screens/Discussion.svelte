<script lang="ts">
  import { app, touch } from '../lib/store.svelte'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'
  import { fmtDay } from '../lib/util'
  import { tick } from 'svelte'

  let err = $state('')
  let sending = $state(false)
  let scroller = $state<HTMLDivElement>()
  let lastTyping = 0
  let loadingOlder = false
  let noMore = $state<Record<string, boolean>>({})
  /** Nombre de messages affichés (les plus récents). On en ajoute en remontant. */
  let shown = $state(80)
  let menu = $state(false)
  let renaming = $state('')
  let adding = $state<string[]>([])
  let panel = $state<'' | 'rename' | 'add'>('')

  const conv = $derived(app.current)
  const list = $derived(app.conv ? app.msgs[app.conv] : undefined)
  const inThisCall = $derived(app.inCall && app.conv === app.callConv)
  const callPeople = $derived(conv ? conv.members.filter((m) => m.id !== app.me?.id).slice(0, 2) : [])
  const typers = $derived.by(() => {
    const t = app.conv ? app.typing[app.conv] : undefined
    if (!t || !app.prefs.typing) return ''
    const names = Object.keys(t).filter((id) => id !== app.me?.id).map((id) => app.user(id)?.display_name ?? '?')
    if (!names.length) return ''
    return names.length === 1 ? `${names[0]} écrit` : names.length === 2 ? `${names[0]} et ${names[1]} écrivent` : 'Plusieurs personnes écrivent'
  })
  const draft = $derived(app.conv ? app.drafts[app.conv] ?? '' : '')
  const canManage = $derived(!!conv && conv.is_group && !conv.is_default)
  const addable = $derived(conv ? app.friends.friends.filter((f) => !conv.members.some((m) => m.id === f.id)) : [])

  $effect(() => { app.conv; shown = 80; menu = false; panel = '' })

  // Heures formatées une seule fois par message (cache).
  const timeFmt = $derived(new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', hour12: !app.prefs.h24 }))
  const timeCache = new Map<string, string>()
  function hhmm(id: string, iso: string) {
    const k = id + (app.prefs.h24 ? '' : 'a')
    let v = timeCache.get(k)
    if (!v) { v = timeFmt.format(new Date(iso)); timeCache.set(k, v) }
    return v
  }

  const rows = $derived.by(() => {
    const src = list ?? []
    const slice = src.slice(Math.max(0, src.length - shown))
    const out: { kind: 'day' | 'msg'; key: string; day?: string; m?: (typeof src)[number]; first?: boolean; live?: boolean }[] = []
    let prevDay = ''
    let prevAuthor = ''
    let prevTime = 0
    for (const m of slice) {
      const t = Date.parse(m.created_at)
      const d = m.created_at.slice(0, 10)
      if (d !== prevDay) { out.push({ kind: 'day', key: 'd' + d, day: fmtDay(m.created_at) }); prevDay = d; prevAuthor = '' }
      const first = m.author_id !== prevAuthor || t - prevTime > 5 * 60_000
      out.push({ kind: 'msg', key: m.id, m, first, live: app.live.has(m.id) })
      prevAuthor = m.author_id; prevTime = t
    }
    return out.reverse()
  })

  function setDraft(v: string) { if (app.conv) app.drafts[app.conv] = v }

  async function send(e: Event) {
    e.preventDefault()
    const text = draft.trim()
    if (!text || sending) return
    sending = true; err = ''
    try {
      await app.send(text)
      setDraft('')
      await tick()
      scroller?.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (x) {
      err = (x as Error).message
    } finally {
      sending = false
    }
  }

  function onKey(e: KeyboardEvent) {
    // Sur téléphone, Entrée fait un retour à la ligne : on envoie avec le bouton.
    if (e.key === 'Enter' && !e.shiftKey && app.prefs.enter && !touch) send(e)
  }
  function onInput(e: Event) {
    setDraft((e.currentTarget as HTMLTextAreaElement).value)
    const now = Date.now()
    if (now - lastTyping > 2500) { lastTyping = now; app.sendTyping() }
  }
  async function onScroll() {
    if (!scroller || loadingOlder || !app.conv) return
    if (scroller.scrollHeight + scroller.scrollTop - scroller.clientHeight < 120) {
      const total = list?.length ?? 0
      if (shown < total) { shown += 80; return }
      if (noMore[app.conv]) return
      loadingOlder = true
      const id = app.conv
      try { if (await app.loadOlder(id)) shown += 50; else noMore[id] = true } catch { /* réessai au prochain scroll */ } finally { loadingOlder = false }
    }
  }
  async function doRename(e: Event) {
    e.preventDefault()
    if (!conv) return
    try { await app.renameConv(conv.id, renaming); panel = '' } catch (x) { err = (x as Error).message }
  }
  async function doAdd() {
    if (!conv || !adding.length) return
    try { await app.addMembers(conv.id, adding); adding = []; panel = '' } catch (x) { err = (x as Error).message }
  }
  async function doLeave() {
    if (!conv) return
    try { await app.leaveConv(conv.id); menu = false } catch (x) { err = (x as Error).message }
  }
  const isMine = (id: string) => id === app.me?.id
</script>

<section class="scr dis" style="display:flex;flex-direction:column;gap:12px">
  <div class="call" class:off={!inThisCall} style="flex:0 0 clamp(200px,34vh,320px)">
    <div class="top">
      <div style="position:relative;min-height:200px;border-radius:var(--radius);border:1px solid var(--border);background:repeating-linear-gradient(135deg,var(--surface) 0 14px,var(--surface2) 14px 28px);display:flex;flex-direction:column;justify-content:space-between;padding:14px">
        <span style="align-self:flex-start;font-size:12px;font-weight:600;background:var(--bg);padding:6px 10px;border-radius:9px">Appel · {app.convName(conv)} · le son arrive dans la prochaine mise à jour</span>
        <div style="align-self:center;display:flex;gap:10px;background:var(--bg);padding:8px;border-radius:16px">
          <button class="nb" class:off={!app.mic} onclick={() => app.toggleMic()} aria-pressed={!app.mic} aria-label="Couper le micro" title="Micro" style="background:{app.mic ? 'var(--surface2)' : '#7a2e31'};color:var(--text)"><span class="sl"></span><Icon name="mic" /></button>
          <button class="nb" aria-label="Caméra (bientôt)" title="Caméra (bientôt)" style="color:var(--text)"><Icon name="camera" /></button>
          <button class="nb" aria-label="Partager l'écran (bientôt)" title="Partage d'écran (bientôt)" style="color:var(--text)"><Icon name="screen" /></button>
          <button class="nb" class:off={app.deaf} onclick={() => app.toggleDeaf()} aria-pressed={app.deaf} aria-label="Couper le son (casque)" title="Casque" style="background:{app.deaf ? '#7a2e31' : 'var(--surface2)'};color:var(--text)"><span class="sl"></span><Icon name="headset" /></button>
          <button class="nb" onclick={() => app.leaveCall()} aria-label="Quitter l'appel" title="Quitter l'appel" style="background:#d93d42;color:#ffffff;margin-left:16px"><Icon name="hangup" sw={2.2} /></button>
        </div>
      </div>
      <div class="side" style="display:flex;flex-direction:column;gap:12px">
        {#each callPeople as p, i (p.id)}
          <div class="card flat" class:talk={i === 0 && inThisCall} style="flex:1;min-height:90px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px">
            <Avatar name={p.display_name} seed={p.id} size={56} font={20} border={0} />
            <span style="font-size:13px;font-weight:600">{p.display_name}</span>
          </div>
        {/each}
      </div>
    </div>
  </div>

  <div class="dwrap">
    <nav class="dlist" aria-label="Discussions" style="width:68px;flex-shrink:0;display:flex;flex-direction:column;align-items:center;gap:8px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:10px 0;overflow-y:auto">
      <button class="nb" onclick={() => app.go('con')} aria-label="Nouvelle discussion" title="Nouvelle discussion (choisis des amis)" style="border:1px dashed var(--muted);padding:0;flex-shrink:0"><Icon name="plus" sw={2.2} /></button>
      {#each app.convs as c (c.id)}
        <button class="nb" class:on={app.conv === c.id} aria-current={app.conv === c.id ? 'true' : undefined} onclick={() => app.openConv(c.id)} aria-label="{app.convName(c)}{c.unread ? `, ${c.unread} non lus` : ''}" title={app.convName(c)} style="padding:0 5px;flex-shrink:0">
          <Avatar name={app.convName(c)} seed={c.id} size={34} border={0} />
          {#if c.unread}<span class="badge">{c.unread > 99 ? '99+' : c.unread}</span>{/if}
        </button>
      {/each}
    </nav>

    <div class="card flat chat">
      {#if conv}
        <div style="display:flex;align-items:center;gap:10px;padding:10px 12px 10px 16px;border-bottom:1px solid var(--border);flex-wrap:wrap;position:relative">
          <h1 style="margin:0;font:700 18px 'Space Grotesk',sans-serif;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{app.convName(conv)}</h1>
          <span style="display:flex;margin-left:6px">
            {#each conv.members.slice(0, 8) as m (m.id)}
              <span title={m.display_name} style="margin-left:-6px"><Avatar name={m.display_name} seed={m.id} size={26} font={10} dot={app.online[m.id] ? '#5fd08a' : ''} /></span>
            {/each}
            {#if conv.members.length > 8}<span style="margin-left:4px;font-size:12px;color:var(--muted)">+{conv.members.length - 8}</span>{/if}
          </span>
          <div style="flex:1"></div>
          {#if app.link === 'off'}<span role="status" style="font-size:12px;font-weight:600;color:var(--accent)">Reconnexion…</span>{/if}
          {#if !inThisCall}
            <button class="btn" onclick={() => app.joinCall()} style="background:#23854f;color:#ffffff;display:flex;align-items:center;gap:8px"><Icon name="phone" size={18} sw={2.2} /><span class="hide-sm">Rejoindre l'appel</span></button>
          {/if}
          {#if canManage}
            <button class="nb" onclick={() => (menu = !menu)} aria-expanded={menu} aria-label="Options du groupe" title="Options du groupe" style="font-size:20px;font-weight:700">⋯</button>
          {/if}
          {#if menu && canManage}
            <div class="card flat msg" style="position:absolute;right:12px;top:calc(100% + 6px);z-index:6;padding:8px;display:flex;flex-direction:column;gap:4px;min-width:220px;box-shadow:0 16px 36px rgba(0,0,0,.45)">
              <button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => { renaming = conv.name ?? ''; panel = 'rename'; menu = false }}>Renommer le groupe</button>
              <button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => { adding = []; panel = 'add'; menu = false }}>Ajouter des amis</button>
              <button class="tab" style="justify-content:flex-start;color:#ff8a8a" onclick={doLeave}>Quitter le groupe</button>
            </div>
          {/if}
        </div>
        {#if panel === 'rename'}
          <form onsubmit={doRename} style="display:flex;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border)">
            <label for="g-name" class="sr">Nom du groupe</label>
            <input id="g-name" bind:value={renaming} maxlength="48" placeholder="Nom du groupe" class="field" style="flex:1">
            <button class="btn" type="submit" style="background:var(--accent);color:var(--on-accent)">OK</button>
            <button class="btn" type="button" onclick={() => (panel = '')} style="background:var(--surface2);color:var(--text)">Annuler</button>
          </form>
        {:else if panel === 'add'}
          <div style="display:flex;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border);flex-wrap:wrap;align-items:center">
            {#each addable as f (f.id)}
              <button class="pill" class:on={adding.includes(f.id)} onclick={() => (adding = adding.includes(f.id) ? adding.filter((x) => x !== f.id) : [...adding, f.id])}>{f.display_name}</button>
            {:else}
              <span style="font-size:13px;color:var(--muted)">Tous tes amis sont déjà dans ce groupe.</span>
            {/each}
            <span style="flex:1"></span>
            <button class="btn" onclick={doAdd} disabled={!adding.length} style="background:var(--accent);color:var(--on-accent);opacity:{adding.length ? 1 : 0.5}">Ajouter</button>
            <button class="btn" onclick={() => (panel = '')} style="background:var(--surface2);color:var(--text)">Fermer</button>
          </div>
        {/if}
        <div bind:this={scroller} onscroll={onScroll} class="msgs" class:noava={!app.prefs.avatars} aria-live="polite">
          {#if typers}<div style="font-size:13px;color:var(--muted)">{typers} <span class="dot">●</span><span class="dot" style="animation-delay:.2s">●</span><span class="dot" style="animation-delay:.4s">●</span></div>{/if}
          {#each rows as r (r.key)}
            {#if r.kind === 'day'}
              <div style="align-self:center;font-size:12px;color:var(--muted);padding:6px 12px;border-radius:999px;background:var(--surface2);margin:8px 0">{r.day}</div>
            {:else if r.m}
              {@const who = app.user(r.m.author_id)?.display_name ?? 'Ancien membre'}
              <div class="row" class:msg={r.live} class:me={isMine(r.m.author_id)} style="display:flex;gap:10px;align-items:flex-end;margin-top:{r.first ? 8 : 0}px">
                <span style="width:32px;flex-shrink:0;visibility:{r.first ? 'visible' : 'hidden'}"><Avatar name={who} seed={r.m.author_id} size={32} border={0} /></span>
                <div class="bub" style="max-width:78%;border-radius:16px;padding:9px 13px;font-size:14px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere">
                  {#if r.first}<b style="font-size:12px">{who}</b> <span style="font-size:12px;opacity:.85">{hhmm(r.m.id, r.m.created_at)}</span><br>{/if}{r.m.content}
                </div>
              </div>
            {/if}
          {:else}
            <p style="margin:auto;color:var(--muted);font-size:14px">{list ? 'Aucun message. Lance la discussion !' : 'Chargement…'}</p>
          {/each}
        </div>
        <form onsubmit={send} style="display:flex;gap:8px;padding:10px;border-top:1px solid var(--border);flex-wrap:wrap;align-items:flex-end">
          <label for="fz-msg" class="sr">Message</label>
          <textarea id="fz-msg" value={draft} onkeydown={onKey} oninput={onInput} rows="1" maxlength="4000" placeholder="Écris un message…" autocomplete="off" enterkeyhint={touch ? 'enter' : 'send'} style="flex:1;min-width:0;min-height:44px;max-height:140px;border-radius:12px;border:1px solid var(--field);background:var(--bg);color:var(--text);padding:11px 14px;font:15px Inter,sans-serif;resize:none;field-sizing:content"></textarea>
          <button class="btn" type="submit" disabled={sending || !draft.trim()} style="background:var(--accent);color:var(--on-accent);opacity:{sending || !draft.trim() ? 0.55 : 1}">Envoyer</button>
          {#if err}<p role="alert" style="flex-basis:100%;margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
        </form>
      {:else}
        <p style="margin:auto;color:var(--muted);padding:20px;text-align:center">Aucune discussion. Ajoute des amis dans Contacts pour en créer une.</p>
      {/if}
    </div>
  </div>
</section>
