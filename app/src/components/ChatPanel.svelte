<script lang="ts">
  // Liste des messages + champ de saisie, pour une discussion privée comme pour un salon de serveur.
  import { app, touch } from '../lib/store.svelte'
  import Avatar from './Avatar.svelte'
  import { fmtDay } from '../lib/util'
  import { tick } from 'svelte'
  import { openLink } from '../lib/notify'

  let { convId, placeholder = 'Écris un message…', empty = 'Aucun message. Lance la discussion !' }: { convId: string; placeholder?: string; empty?: string } = $props()

  let err = $state('')
  let sending = $state(false)
  let scroller = $state<HTMLDivElement>()
  let lastTyping = 0
  let loadingOlder = false
  let noMore = $state<Record<string, boolean>>({})
  /** Nombre de messages affichés (les plus récents). On en ajoute en remontant. */
  let shown = $state(80)
  let joining = $state('')

  const list = $derived(app.msgs[convId])
  const typers = $derived.by(() => {
    const t = app.typing[convId]
    if (!t || !app.prefs.typing) return ''
    const names = Object.keys(t).filter((id) => id !== app.me?.id).map((id) => app.user(id)?.display_name ?? '?')
    if (!names.length) return ''
    return names.length === 1 ? `${names[0]} écrit` : names.length === 2 ? `${names[0]} et ${names[1]} écrivent` : 'Plusieurs personnes écrivent'
  })
  const draft = $derived(app.drafts[convId] ?? '')

  $effect(() => { convId; shown = 80; err = '' })

  const timeFmt = $derived(new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', hour12: !app.prefs.h24 }))
  const timeCache = new Map<string, string>()
  function hhmm(id: string, iso: string) {
    const k = id + (app.prefs.h24 ? '' : 'a')
    let v = timeCache.get(k)
    if (!v) { v = timeFmt.format(new Date(iso)); timeCache.set(k, v) }
    return v
  }

  const INVITE = /fiscord:\/\/invite\/([A-Za-z0-9]{4,16})/
  const rows = $derived.by(() => {
    const src = list ?? []
    const slice = src.slice(Math.max(0, src.length - shown))
    const out: { kind: 'day' | 'msg'; key: string; day?: string; m?: (typeof src)[number]; first?: boolean; live?: boolean; invite?: string }[] = []
    let prevDay = ''
    let prevAuthor = ''
    let prevTime = 0
    for (const m of slice) {
      const t = Date.parse(m.created_at)
      const d = m.created_at.slice(0, 10)
      if (d !== prevDay) { out.push({ kind: 'day', key: 'd' + d, day: fmtDay(m.created_at) }); prevDay = d; prevAuthor = '' }
      const first = m.author_id !== prevAuthor || t - prevTime > 5 * 60_000
      out.push({ kind: 'msg', key: m.id, m, first, live: app.live.has(m.id), invite: m.content.match(INVITE)?.[1] })
      prevAuthor = m.author_id; prevTime = t
    }
    return out.reverse()
  })

  function setDraft(v: string) { app.drafts[convId] = v }

  async function send(e: Event) {
    e.preventDefault()
    const text = draft.trim()
    if (!text || sending) return
    sending = true; err = ''
    try {
      await app.send(text, convId)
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
    if (!scroller || loadingOlder) return
    if (scroller.scrollHeight + scroller.scrollTop - scroller.clientHeight < 120) {
      const total = list?.length ?? 0
      if (shown < total) { shown += 80; return }
      if (noMore[convId]) return
      loadingOlder = true
      const id = convId
      try { if (await app.loadOlder(id)) shown += 50; else noMore[id] = true } catch { /* réessai au prochain scroll */ } finally { loadingOlder = false }
    }
  }
  async function join(code: string) {
    joining = code; err = ''
    try { await app.joinGuild(code) } catch (x) { err = (x as Error).message } finally { joining = '' }
  }
  // Liens cliquables (ouverts dans le navigateur du système).
  const URL_RE = /(https?:\/\/[^\s<]+)/g
  function parts(text: string) {
    return text.split(URL_RE).map((p, i) => ({ link: i % 2 === 1, t: p }))
  }
  const isMine = (id: string) => id === app.me?.id
</script>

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
          {#if r.first}<b style="font-size:12px">{who}</b> <span style="font-size:12px;opacity:.85">{hhmm(r.m.id, r.m.created_at)}</span><br>{/if}{#each parts(r.m.content) as p, i (i)}{#if p.link}<a href={p.t} onclick={(e) => { e.preventDefault(); openLink(p.t) }} rel="noopener noreferrer" style="color:inherit;text-decoration:underline">{p.t}</a>{:else}{p.t}{/if}{/each}
          {#if r.invite}
            <span style="display:flex;align-items:center;gap:10px;margin-top:8px;padding:10px;border-radius:12px;background:var(--bg);color:var(--text);white-space:normal">
              <span style="flex:1;min-width:0"><b style="display:block;font-size:13px">Invitation à un serveur</b><span style="font:12px 'JetBrains Mono',monospace;color:var(--muted)">{r.invite}</span></span>
              <button class="btn" onclick={() => join(r.invite!)} disabled={!!joining} style="height:38px;background:#23854f;color:#fff">{joining === r.invite ? '…' : 'Rejoindre'}</button>
            </span>
          {/if}
        </div>
      </div>
    {/if}
  {:else}
    <p style="margin:auto;color:var(--muted);font-size:14px;text-align:center;padding:0 12px">{list ? empty : 'Chargement…'}</p>
  {/each}
</div>
<form onsubmit={send} class="composer" style="display:flex;gap:8px;padding:10px;border-top:1px solid var(--border);flex-wrap:wrap;align-items:flex-end">
  <label for="fz-msg" class="sr">Message</label>
  <textarea id="fz-msg" value={draft} onkeydown={onKey} oninput={onInput} rows="1" maxlength="4000" {placeholder} autocomplete="off" enterkeyhint={touch ? 'enter' : 'send'} style="flex:1;min-width:0;min-height:44px;max-height:140px;border-radius:12px;border:1px solid var(--field);background:var(--bg);color:var(--text);padding:11px 14px;font:15px Inter,sans-serif;resize:none;field-sizing:content"></textarea>
  <button class="btn" type="submit" disabled={sending || !draft.trim()} style="background:var(--accent);color:var(--on-accent);opacity:{sending || !draft.trim() ? 0.55 : 1}">Envoyer</button>
  {#if err}<p role="alert" style="flex-basis:100%;margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
</form>
