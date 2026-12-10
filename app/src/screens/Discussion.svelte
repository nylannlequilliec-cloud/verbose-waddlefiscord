<script lang="ts">
  import { app } from '../lib/store.svelte'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'
  import { fmtTime, fmtDay } from '../lib/util'
  import { tick } from 'svelte'

  let draft = $state('')
  let err = $state('')
  let sending = $state(false)
  let scroller = $state<HTMLDivElement>()
  let lastTyping = 0
  let loadingOlder = false
  let noMore = $state<Record<string, boolean>>({})

  const conv = $derived(app.current)
  const list = $derived(app.conv ? app.msgs[app.conv] ?? [] : [])
  const inThisCall = $derived(app.inCall && app.conv === app.callConv)
  const callPeople = $derived(conv ? conv.members.slice(0, 2) : [])
  const typer = $derived.by(() => {
    const t = app.conv ? app.typing[app.conv] : undefined
    return t && app.prefs.typing ? app.user(t.user)?.display_name ?? 'Quelqu\'un' : ''
  })

  // Groupe les messages : séparateur de jour + messages d'affilée du même auteur.
  const rows = $derived.by(() => {
    const out: { kind: 'day' | 'msg'; key: string; day?: string; m?: (typeof list)[number]; first?: boolean }[] = []
    let prevDay = ''
    let prevAuthor = ''
    let prevTime = 0
    for (const m of list) {
      const d = new Date(m.created_at).toDateString()
      if (d !== prevDay) { out.push({ kind: 'day', key: 'd' + d, day: fmtDay(m.created_at) }); prevDay = d; prevAuthor = '' }
      const t = new Date(m.created_at).getTime()
      const first = m.author_id !== prevAuthor || t - prevTime > 5 * 60_000
      out.push({ kind: 'msg', key: m.id, m, first })
      prevAuthor = m.author_id; prevTime = t
    }
    return out.reverse() // affichage en column-reverse : le plus récent en bas
  })

  async function send(e: Event) {
    e.preventDefault()
    const text = draft.trim()
    if (!text || sending) return
    sending = true; err = ''
    try {
      await app.send(text)
      draft = ''
      await tick()
      scroller?.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (x) {
      err = (x as Error).message
    } finally {
      sending = false
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && app.prefs.enter) send(e)
  }
  function onInput() {
    const now = Date.now()
    if (now - lastTyping > 2500) { lastTyping = now; app.sendTyping() }
  }
  async function onScroll() {
    // column-reverse : on remonte vers les anciens messages quand scrollTop approche du minimum.
    if (!scroller || loadingOlder || !app.conv || noMore[app.conv]) return
    if (scroller.scrollHeight + scroller.scrollTop - scroller.clientHeight < 80) {
      loadingOlder = true
      const id = app.conv
      try { if (!(await app.loadOlder(id))) noMore[id] = true } finally { loadingOlder = false }
    }
  }
  const isMine = (id: string) => id === app.me?.id
</script>

<section class="scr" style="display:flex;flex-direction:column;gap:12px;height:calc(100dvh - 64px - 32px);min-height:480px;margin-bottom:-84px">
  <div class="call" class:off={!inThisCall} style="flex:0 0 clamp(200px,34vh,320px)">
    <div class="top">
      <div style="position:relative;min-height:220px;border-radius:var(--radius);border:1px solid var(--border);background:repeating-linear-gradient(135deg,var(--surface) 0 14px,var(--surface2) 14px 28px);display:flex;flex-direction:column;justify-content:space-between;padding:14px">
        <span style="align-self:flex-start;font-size:12px;font-weight:600;background:var(--bg);padding:6px 10px;border-radius:9px">Appel · {app.convName(conv)} · audio réel au jalon 3</span>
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
          <div class="card flat" class:talk={i === 0} style="flex:1;min-height:100px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px">
            <Avatar name={p.display_name} seed={p.id} size={56} font={20} border={0} />
            <span style="font-size:13px;font-weight:600">{p.display_name}</span>
          </div>
        {/each}
      </div>
    </div>
  </div>

  <div class="dwrap" style="flex:1;min-height:280px;display:flex;gap:12px">
    <div class="dlist" style="width:68px;flex-shrink:0;display:flex;flex-direction:column;align-items:center;gap:8px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:10px 0;overflow-y:auto">
      <button class="nb" onclick={() => app.go('con')} aria-label="Nouvelle discussion" title="Nouvelle discussion (choisis des contacts)" style="border:1px dashed var(--muted);padding:0;flex-shrink:0"><Icon name="plus" sw={2.2} /></button>
      {#each app.convs as c (c.id)}
        <button class="nb" class:on={app.conv === c.id} onclick={() => app.openConv(c.id)} aria-label={app.convName(c)} title={app.convName(c)} style="padding:0 5px;flex-shrink:0">
          <Avatar name={app.convName(c)} seed={c.id} size={34} border={0} />
        </button>
      {/each}
    </div>

    <div class="card flat" style="flex:1;min-width:0;display:flex;flex-direction:column">
      {#if conv}
        <div style="display:flex;align-items:center;gap:10px;padding:10px 12px 10px 16px;border-bottom:1px solid var(--border);flex-wrap:wrap">
          <h1 style="margin:0;font:700 18px 'Space Grotesk',sans-serif">{app.convName(conv)}</h1>
          <span style="display:flex;margin-left:6px">
            {#each conv.members.slice(0, 8) as m (m.id)}
              <span title={m.display_name} style="margin-left:-6px"><Avatar name={m.display_name} seed={m.id} size={26} font={10} dot={app.online[m.id] ? '#5fd08a' : ''} /></span>
            {/each}
          </span>
          <div style="flex:1"></div>
          {#if app.link === 'off'}<span style="font-size:12px;color:#f2c14e">Reconnexion…</span>{/if}
          {#if !inThisCall}
            <button class="btn" onclick={() => app.joinCall()} style="background:#23854f;color:#ffffff;display:flex;align-items:center;gap:8px"><Icon name="phone" size={18} sw={2.2} />Rejoindre l'appel</button>
          {/if}
        </div>
        <div bind:this={scroller} onscroll={onScroll} class:noava={!app.prefs.avatars} style="flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column-reverse;gap:6px;padding:16px">
          {#if typer}<div class="msg" style="font-size:13px;color:var(--muted)">{typer} écrit <span class="dot">●</span><span class="dot" style="animation-delay:.2s">●</span><span class="dot" style="animation-delay:.4s">●</span></div>{/if}
          {#each rows as r (r.key)}
            {#if r.kind === 'day'}
              <div style="align-self:center;font-size:12px;color:var(--muted);padding:6px 12px;border-radius:999px;background:var(--surface2);margin:8px 0">{r.day}</div>
            {:else if r.m}
              {@const who = app.user(r.m.author_id)?.display_name ?? '?'}
              <div class="msg" class:me={isMine(r.m.author_id)} style="display:flex;gap:10px;align-items:flex-end;margin-top:{r.first ? 8 : 0}px">
                <span style="width:32px;flex-shrink:0;visibility:{r.first ? 'visible' : 'hidden'}"><Avatar name={who} seed={r.m.author_id} size={32} border={0} /></span>
                <div class="bub" style="max-width:70%;border-radius:16px;padding:9px 13px;font-size:14px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere">
                  {#if r.first}<b style="font-size:12px">{who}</b> <span style="font-size:12px;opacity:.85">{fmtTime(r.m.created_at, app.prefs.h24)}</span><br>{/if}{r.m.content}
                </div>
              </div>
            {/if}
          {:else}
            <p style="margin:auto;color:var(--muted);font-size:14px">Aucun message. Lance la discussion !</p>
          {/each}
        </div>
        <form onsubmit={send} style="display:flex;gap:8px;padding:12px;border-top:1px solid var(--border);flex-wrap:wrap">
          <label for="fz-msg" class="sr">Message</label>
          <textarea id="fz-msg" bind:value={draft} onkeydown={onKey} oninput={onInput} rows="1" maxlength="4000" placeholder="Écris un message…" autocomplete="off" style="flex:1;min-width:0;min-height:44px;max-height:140px;border-radius:12px;border:1px solid var(--field);background:var(--bg);color:var(--text);padding:12px 14px;font:14px Inter,sans-serif;resize:none;field-sizing:content"></textarea>
          <button class="btn" type="submit" disabled={sending} style="background:var(--accent);color:var(--on-accent)">Envoyer</button>
          {#if err}<p role="alert" style="flex-basis:100%;margin:0;font-size:13px;color:#ff8a8a">{err}</p>{/if}
        </form>
      {:else}
        <p style="margin:auto;color:var(--muted)">Aucune discussion. Va dans Contacts pour en créer une.</p>
      {/if}
    </div>
  </div>
</section>
