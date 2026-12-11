<script lang="ts">
  import { app } from '../lib/store.svelte'
  import Icon from './Icon.svelte'
  import WinCtl from './WinCtl.svelte'
  import { updater } from '../lib/update.svelte'
  import { ini, col } from '../lib/util'
  import { STATUS, type PresenceStatus } from '../lib/profile'
  import Avatar from './Avatar.svelte'

  const ST: PresenceStatus[] = ['online', 'idle', 'dnd', 'invisible']
  const ST_HINT: Record<PresenceStatus, string> = { online: '', idle: '', dnd: 'Coupe sons et notifications', invisible: 'Tu vois tout, on te voit hors ligne' }
  let q = $state('')

  // --- Statut perso (emoji + texte + expiration)
  const EMOJIS = ['😀', '😎', '🎮', '🎧', '💻', '📚', '🍕', '☕', '😴', '🤒', '🏃', '🎉', '🔥', '❤️', '🌙', '🚗']
  const EXP: [string, string][] = [['30', '30 min'], ['60', '1 h'], ['240', '4 h'], ['day', "Aujourd'hui"], ['', 'Jamais']]
  let csText = $state('')
  let csEmoji = $state('')
  let csExp = $state('')
  let emojiOpen = $state(false)
  $effect(() => { if (app.prof) { const c = app.customStatus; csText = c?.text ?? ''; csEmoji = c?.emoji ?? ''; csExp = ''; emojiOpen = false } })
  function expiry(v: string): string | null {
    if (!v) return null
    const d = new Date()
    if (v === 'day') d.setHours(23, 59, 59, 0)
    else d.setMinutes(d.getMinutes() + parseInt(v))
    return d.toISOString()
  }
  function saveCs(e: Event) {
    e.preventDefault()
    app.setCustomStatus(csText.trim() || csEmoji ? { text: csText, emoji: csEmoji, expires_at: expiry(csExp) } : null)
    app.prof = false
  }
  const csLeft = $derived.by(() => {
    const x = app.customStatus?.expires_at
    if (!x) return ''
    const m = Math.round((Date.parse(x) - app.now) / 60000)
    return m <= 0 ? '' : m < 60 ? `encore ${m} min` : `jusqu'à ${new Date(x).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
  })

  const results = $derived.by(() => {
    const ql = q.trim().toLowerCase()
    const all = [
      ...app.convs.map((c) => ({ key: 'c' + c.id, name: app.convName(c), kind: c.is_group ? 'Groupe' : 'Discussion', go: () => { app.go('dis'); app.openConv(c.id) } })),
      // Un contact trouvé ouvre directement la discussion avec lui (comme Ctrl+K sur Discord).
      ...app.users.filter((u) => u.id !== app.me?.id).map((u) => ({ key: 'u' + u.id, name: u.display_name, kind: 'Contact', go: () => app.openDm(u.id) })),
    ]
    return (ql ? all.filter((r) => r.name.toLowerCase().includes(ql)) : all.slice(0, 6)).slice(0, 12)
  })
  const myName = $derived(app.me?.display_name ?? 'Toi')
  // Onglet actif de chaque barre : le rectangle de couleur glisse jusqu'à lui (-1 = aucun).
  const mainIdx = $derived(app.screen === 'dis' ? 0 : app.screen === 'con' ? 1 : app.screen === 'com' ? 2 : -1)
  const altIdx = $derived(app.screen === 'ami' ? 0 : app.screen === 'set' ? (app.setTab === 'profil' ? 1 : 2) : -1)
  // Pastille sur le bouton de bascule : il se passe quelque chose sur la barre cachée.
  const hiddenNews = $derived(app.alt ? app.totalUnread + app.missedN > 0 : app.friends.incoming.length > 0)
  let qIn = $state<HTMLInputElement>()
  // Recherche ouverte : le curseur est tout de suite dans le champ.
  $effect(() => { if (app.search) { q = ''; setTimeout(() => qIn?.focus(), 30) } })
  function outside(e: PointerEvent) {
    const t = e.target as HTMLElement
    if ((app.search || app.prof) && !t.closest('.drop') && !t.closest('.hright')) { app.search = false; app.prof = false }
    if (emojiOpen && !t.closest('.emo')) emojiOpen = false
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') { app.search = false; app.prof = false }
    // Ctrl+K : recherche rapide (comme Discord).
    if (app.prefs.searchKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); app.search = !app.search; app.prof = false }
  }
  /** Entrée dans la recherche : ouvre le premier résultat. */
  function enter(e: KeyboardEvent) {
    if (e.key === 'Enter' && results[0]) { results[0].go(); app.search = false }
  }
</script>

<svelte:window onpointerdown={outside} onkeydown={key} />

<header data-tauri-drag-region style="position:relative;height:64px;flex-shrink:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:16px;padding:0 20px;background:var(--nav-bg,var(--surface));border-bottom:1px solid var(--border);z-index:12;transition:background .4s">
  <nav data-tauri-drag-region aria-label="Navigation principale" class="stack" style="perspective:600px">
    <div data-tauri-drag-region class="grp hg" class:hide={app.alt} inert={app.alt}>
      <span class="ind" class:off={mainIdx < 0} style="--i:{Math.max(0, mainIdx)}" aria-hidden="true">{#key mainIdx}<i></i>{/key}</span>
      <button class="tab" class:on={app.screen === 'dis'} aria-current={app.screen === 'dis' ? 'page' : undefined} onclick={() => app.go('dis')} aria-label="Discussion{app.totalUnread ? `, ${app.totalUnread} non lus` : ''}" title="Discussion"><Icon name="chat" size={22} />{#if app.totalUnread}<span class="badge">{app.totalUnread > 99 ? '99+' : app.totalUnread}</span>{/if}</button>
      <button class="tab" class:on={app.screen === 'con'} aria-current={app.screen === 'con' ? 'page' : undefined} onclick={() => app.go('con')} aria-label="Appels{app.missedN ? `, ${app.missedN} appels manqués` : ''}" title="Appels"><Icon name="phone" size={22} />{#if app.missedN}<span class="badge">{app.missedN}</span>{/if}</button>
      <button class="tab" class:on={app.screen === 'com'} onclick={() => app.go('com')} aria-label="Communautés{app.guildUnread ? ', non lu' : ''}" aria-current={app.screen === 'com' ? 'page' : undefined} title="Communautés"><Icon name="coms" size={22} />{#if app.guildUnread && app.screen !== 'com'}<span class="badge" style="min-width:12px;height:12px;padding:0;top:2px;right:2px"></span>{/if}</button>
    </div>
    <div data-tauri-drag-region class="grp hg" class:hide={!app.alt} inert={!app.alt}>
      <span class="ind" class:off={altIdx < 0} style="--i:{Math.max(0, altIdx)}" aria-hidden="true">{#key altIdx}<i></i>{/key}</span>
      <button class="tab" class:on={app.screen === 'ami'} aria-current={app.screen === 'ami' ? 'page' : undefined} onclick={() => app.go('ami')} aria-label="Amis{app.friends.incoming.length ? `, ${app.friends.incoming.length} demandes d'ami` : ''}" title="Amis"><Icon name="users" size={22} />{#if app.friends.incoming.length}<span class="badge">{app.friends.incoming.length}</span>{/if}</button>
      <button class="tab" class:on={app.screen === 'set' && app.setTab === 'profil'} aria-current={app.screen === 'set' && app.setTab === 'profil' ? 'page' : undefined} onclick={() => app.openSettings('profil')} aria-label="Mon profil" title="Mon profil"><Icon name="user" size={22} /></button>
      <button class="tab" class:on={app.screen === 'set' && app.setTab !== 'profil'} aria-current={app.screen === 'set' && app.setTab !== 'profil' ? 'page' : undefined} onclick={() => app.openSettings(app.setTab === 'profil' ? 'apparence' : app.setTab)} aria-label="Paramètres" title="Paramètres"><Icon name="gear" size={22} /></button>
    </div>
  </nav>
  <div data-tauri-drag-region class="hright" style="display:flex;align-items:center;justify-content:flex-end;gap:18px">
    {#if updater.next}
      <button class="nb upd" onclick={() => updater.install()} disabled={updater.progress !== null}
        aria-label="Installer la mise à jour {updater.next}" title={updater.error || `Nouvelle version ${updater.next} : clique pour installer et relancer`}>
        {#if updater.progress !== null}<span style="font:700 11px 'JetBrains Mono',monospace">{updater.progress}%</span>{:else}<Icon name="download" sw={2.4} />{/if}
      </button>
    {/if}
    <span aria-hidden="true" style="width:3px;height:30px;border-radius:2px;background:var(--text);opacity:.5;margin:0 -6px 0 10px"></span>
    <button class="nb" class:on={app.search} onclick={() => { app.search = !app.search; app.prof = false }} aria-label="Rechercher" title="Rechercher"><Icon name="search" sw={2.2} /></button>
    <button class="nb" onclick={() => (app.alt = !app.alt)} aria-label="Passer à la 2e navbar" title="Passer à la 2e navbar" style="border:1px solid var(--border)">
      <Icon name="swap" cls={'swap' + (app.alt ? ' alt' : '')} />
      {#if hiddenNews}<span class="badge" style="min-width:10px;height:10px;padding:0;top:3px;right:3px"></span>{/if}
    </button>
    <button class="nb" onclick={() => { app.prof = !app.prof; app.search = false }} aria-label="Profil et statut" title="Profil">
      <Avatar name={myName} seed={app.me?.id ?? myName} id={app.me?.id} size={34} font={13} dot={STATUS[app.statusOf(app.me?.id)][0]} />
    </button>
    <WinCtl />
  </div>
</header>

<style>
  /* Rectangle de l'onglet actif : il glisse d'un onglet à l'autre et s'étire pendant le trajet. */
  .grp{position:relative}
  .ind{position:absolute;left:0;top:50%;height:46px;margin-top:-23px;width:calc((100% - 12px) / 3);transform:translateX(calc(var(--i) * (100% + 6px)));transition:transform calc(.55s*var(--spd)) var(--ease),opacity calc(.25s*var(--spd));display:grid;place-items:center;pointer-events:none;z-index:0}
  .ind.off{opacity:0}
  .ind i{display:block;width:min(150px,calc(100% - 6px));height:100%;border-radius:12px;background:var(--accent);box-shadow:0 6px 20px color-mix(in srgb,var(--accent) 35%,transparent);animation:stretch calc(.55s*var(--spd)) var(--ease)}
  :global(.agrad) .ind i{background:var(--accent-bg)}
  @keyframes stretch{0%{transform:scaleX(.8)}35%{transform:scaleX(1.3) scaleY(.88)}70%{transform:scaleX(.96) scaleY(1.03)}100%{transform:none}}
  header .grp .tab{z-index:1;min-width:150px;height:46px;border-radius:12px}
  header .grp .tab.on,header .grp .tab.on:hover{background:transparent!important}
  @media (max-width:760px){
    .ind{height:40px;margin-top:-20px}
    .ind i{width:calc(100% - 2px);border-radius:11px}
    header .grp .tab{min-width:56px;height:40px;border-radius:11px}
  }
  .upd{background:#2f9e5c!important;color:#fff!important;animation:ringp 2s infinite}
  .upd:hover{transform:scale(1.08)}
  :global(:root.idle) .upd{animation-play-state:paused}
  .sm{position:absolute;top:70px;right:14px;width:320px;max-width:calc(100% - 28px);background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:12px;box-shadow:0 18px 40px rgba(0,0,0,.5);z-index:21;display:flex;flex-direction:column;gap:8px}
  .mecard{display:flex;align-items:center;gap:10px;padding:6px;border:0;border-radius:14px;background:var(--surface2);color:var(--text);cursor:pointer;text-align:left;transition:transform calc(.2s*var(--spd)) var(--ease)}
  .mecard:hover{transform:translateY(-2px)}
  .mi{display:flex;flex-direction:column;min-width:0}
  .mi small{color:var(--muted);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sts{display:grid;grid-template-columns:1fr 1fr;gap:4px}
  .st{display:flex;align-items:center;gap:8px;height:40px;padding:0 10px;border:1px solid transparent;border-radius:12px;background:transparent;color:var(--text);font:600 13px Inter,sans-serif;cursor:pointer;transition:background .2s,border-color .2s}
  .st:hover{background:var(--surface2)}
  .st.on{border-color:var(--accent);background:var(--surface2)}
  .st i{width:10px;height:10px;border-radius:50%;flex-shrink:0}
  .hint{margin:0;font-size:12px;color:var(--muted)}
  .cs{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--border);padding-top:8px}
  .lbl{font-size:12px;font-weight:600;color:var(--muted)}
  .csr{display:flex;gap:6px;align-items:center}
  .csr .field{flex:1;height:40px;min-width:0}
  .csr .btn{height:40px}
  .emo{position:relative}
  .eb{width:40px;height:40px;border-radius:12px;border:1px solid var(--field);background:var(--bg);font-size:20px;cursor:pointer}
  .eg{position:absolute;top:44px;left:0;z-index:5;display:grid;grid-template-columns:repeat(6,34px);gap:2px;padding:6px;border-radius:12px;background:var(--surface);border:1px solid var(--border);box-shadow:0 12px 28px rgba(0,0,0,.45);animation:up calc(.25s*var(--spd)) var(--ease) both}
  .eg button{width:34px;height:34px;border:0;border-radius:8px;background:transparent;font-size:19px;cursor:pointer;color:var(--text)}
  .eg button:hover{background:var(--surface2)}
</style>

<aside class="drop" class:on={app.search} inert={!app.search} aria-label="Recherche" style="position:absolute;top:70px;right:14px;width:340px;max-width:calc(100% - 28px);max-height:70vh;background:var(--surface);border:1px solid var(--border);border-radius:18px;box-shadow:0 20px 40px rgba(0,0,0,.45);padding:16px;display:flex;flex-direction:column;gap:12px;z-index:20">
  <label for="fz-q" style="font:700 17px 'Space Grotesk',sans-serif">Rechercher</label>
  <input id="fz-q" bind:this={qIn} bind:value={q} onkeydown={enter} placeholder="Personne, discussion…" autocomplete="off" style="height:44px;border-radius:12px;border:1px solid var(--field);background:var(--bg);color:var(--text);padding:0 14px;font:14px Inter,sans-serif">
  <div style="display:flex;flex-direction:column;gap:4px;overflow:auto">
    {#each results as s (s.key)}
      <button class="tab msg" onclick={() => { s.go(); app.search = false }} style="justify-content:flex-start;text-align:left;color:var(--text)">
        <span style="width:28px;height:28px;border-radius:9px;display:grid;place-items:center;font-size:12px;font-weight:700;background:{col(s.name)};color:#0d0e12">{ini(s.name)}</span>
        <span style="flex:1">{s.name}</span><span style="font-size:12px;color:var(--muted);font-weight:500">{s.kind}</span>
      </button>
    {:else}
      <p style="margin:0;color:var(--muted);font-size:13px">Rien trouvé.</p>
    {/each}
  </div>
</aside>

<div class="drop sm" class:on={app.prof} inert={!app.prof} aria-label="Statut et profil">
  <button class="mecard" onclick={(e) => app.me && app.openProfile(app.me.id, e.currentTarget)}>
    <Avatar name={myName} seed={app.me?.id ?? myName} id={app.me?.id} size={40} font={14} dot={STATUS[app.statusOf(app.me?.id)][0]} />
    <span class="mi"><b>{myName}</b><small>{app.customOf(app.me?.id) ? `${app.customStatus?.emoji ?? ''} ${app.customStatus?.text ?? ''}` : '@' + (app.me?.username ?? '')}</small></span>
  </button>
  <div class="sts" role="radiogroup" aria-label="Ton statut">
    {#each ST as k (k)}
      <button class="st" class:on={app.status === k} role="radio" aria-checked={app.status === k} onclick={() => app.setStatus(k)} title={ST_HINT[k]}>
        <i style="background:{STATUS[k][0]}"></i><span>{STATUS[k][1]}</span>
      </button>
    {/each}
  </div>
  {#if ST_HINT[app.status]}<p class="hint">{ST_HINT[app.status]}</p>{/if}
  <form class="cs" onsubmit={saveCs}>
    <span class="lbl">Statut perso {#if csLeft}<small>· {csLeft}</small>{/if}</span>
    <div class="csr">
      <span class="emo">
        <button type="button" class="eb" onclick={() => (emojiOpen = !emojiOpen)} aria-label="Choisir un emoji" aria-expanded={emojiOpen}>{csEmoji || '🙂'}</button>
        {#if emojiOpen}<span class="eg">{#each EMOJIS as em (em)}<button type="button" onclick={() => { csEmoji = em; emojiOpen = false }}>{em}</button>{/each}<button type="button" onclick={() => { csEmoji = ''; emojiOpen = false }} aria-label="Sans emoji">∅</button></span>{/if}
      </span>
      <input class="field" bind:value={csText} maxlength="128" placeholder="Qu'est-ce que tu fais ?" aria-label="Texte du statut perso">
    </div>
    <div class="csr">
      <select class="field" bind:value={csExp} aria-label="Effacer après">{#each EXP as [v, l] (v)}<option value={v}>Effacer : {l}</option>{/each}</select>
      <button class="btn" type="submit" style="background:var(--accent);color:var(--on-accent)">OK</button>
      {#if app.customStatus}<button class="btn" type="button" onclick={() => { app.setCustomStatus(null); csText = ''; csEmoji = '' }} style="background:var(--surface2);color:var(--text)" aria-label="Effacer le statut perso">✕</button>{/if}
    </div>
  </form>
  <button class="btn" onclick={() => app.openSettings('profil')} style="background:var(--accent);color:var(--on-accent)">Modifier le profil</button>
  <button class="btn" onclick={() => app.logout()} style="background:var(--surface2);color:var(--text);display:flex;align-items:center;justify-content:center;gap:8px"><Icon name="logout" size={18} />Se déconnecter</button>
</div>
