<script lang="ts">
  import { app } from '../lib/store.svelte'
  import Icon from '../components/Icon.svelte'
  import Avatar from '../components/Avatar.svelte'
  import ChatPanel from '../components/ChatPanel.svelte'
  import CallView from '../components/CallView.svelte'
  import { copyText } from '../lib/notify'
  import { ask } from '../lib/ui-helpers.svelte'
  import { dismiss } from '../lib/dismiss'
  import { layer } from '../lib/ui-helpers.svelte'
  import Pins from '../components/Pins.svelte'
  import { openMenu, muteEntries, type MenuEntry } from '../lib/menu.svelte'
  import type { Conversation } from '../lib/api'

  let err = $state('')
  let menu = $state(false)
  let renaming = $state('')
  let adding = $state<string[]>([])
  let panel = $state<'' | 'rename' | 'add'>('')
  let copied = $state(false)
  let pinsOpen = $state(false)

  const conv = $derived(app.current)
  const canManage = $derived(!!conv && conv.is_group && !conv.is_default)
  const here = $derived(!!conv && app.inCall && app.callConv === conv.id)
  const inside = $derived(conv ? app.inRoom(conv.id) : [])
  const addable = $derived(conv ? app.friends.friends.filter((f) => !conv.members.some((m) => m.id === f.id)) : [])

  $effect(() => { app.conv; menu = false; panel = ''; err = ''; pinsOpen = false })

  // Aucune discussion ouverte mais il y en a : on ouvre la plus utile (la première non lue, sinon la plus récente),
  // au lieu d'afficher « Aucune discussion » alors qu'un message attend.
  $effect(() => {
    if (app.conv || !app.convs.length || picking) return
    const c = app.sortedConvs.find((x) => x.unread && !app.isMuted(x.id)) ?? app.convs[0]
    void app.openConv(c.id)
  })

  // ---------- liste des discussions : nom, aperçu du dernier message, heure
  const dayFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short' })
  const dateFmt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit' })
  function when(iso: string | undefined): string {
    if (!iso) return ''
    const d = new Date(iso), now = new Date(app.now)
    const days = Math.round((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 864e5)
    if (days <= 0) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', hour12: !app.prefs.h24 })
    if (days === 1) return 'hier'
    if (days < 7) return dayFmt.format(d).replace('.', '')
    return dateFmt.format(d)
  }
  function preview(c: Conversation): string {
    const m = c.last_message
    if (!m) return c.is_group ? `${c.members.length} membres` : 'Dis bonjour 👋'
    const who = m.author_id === app.me?.id ? 'Toi : ' : c.is_group ? (app.user(m.author_id)?.display_name.split(' ')[0] ?? '?') + ' : ' : ''
    const body = m.content.trim() || (m.attachments?.length ? (m.attachments[0].mime.startsWith('image/') ? '📷 Image' : '📎 ' + m.attachments[0].filename) : '…')
    return who + body.replace(/\s+/g, ' ')
  }
  /** Avatar d'une discussion privée : celui de l'autre personne (avec son statut). */
  const other = (c: Conversation) => (c.is_group ? undefined : c.members.find((m) => m.id !== app.me?.id))
  function convMenu(c: Conversation): MenuEntry[] {
    const items: MenuEntry[] = [
      { label: app.isPinned(c.id) ? 'Désépingler' : 'Épingler en haut', icon: 'pin', run: () => app.togglePin(c.id) },
    ]
    if (c.unread) items.push({ label: 'Marquer comme lu', icon: 'check', run: () => app.markRead(c.id) })
    return [...items, 'sep', ...muteEntries(c.id)]
  }

  // ---------- nouvelle discussion, directement ici (plus besoin de passer par Appels)
  let picking = $state(false)
  let pickQ = $state('')
  let picked = $state<string[]>([])
  let pickErr = $state('')
  const pickList = $derived(app.friends.friends.filter((f) => !pickQ.trim() || (f.display_name + ' ' + f.username).toLowerCase().includes(pickQ.trim().toLowerCase())))
  function openPicker() { picking = true; pickQ = ''; picked = []; pickErr = '' }
  async function startChat() {
    if (!picked.length) return
    pickErr = ''
    try { await app.startConversation(picked); picking = false } catch (x) { pickErr = (x as Error).message }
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
    menu = false
    if (!(await ask({ title: `Quitter « ${app.convName(conv)} » ?`, text: 'Il faudra qu\'un membre te rajoute pour revenir.', ok: 'Quitter', danger: true }))) return
    try { await app.leaveConv(conv.id) } catch (x) { err = (x as Error).message }
  }
  async function copyMe() {
    if (await copyText('@' + (app.me?.username ?? ''))) { copied = true; setTimeout(() => (copied = false), 1600) }
  }
</script>

<section class="scr dis" style="display:flex;flex-direction:column;gap:12px">
  <div class="dwrap">
    <nav class="dlist" aria-label="Discussions">
      <div class="dl-head">
        <h2>Discussions</h2>
        <button class="nb dl-new" onclick={openPicker} aria-label="Nouvelle discussion" data-tip="Nouvelle discussion"><Icon name="plus" sw={2.2} /></button>
      </div>
      <div class="dl-rows">
        {#each app.sortedConvs as c (c.id)}
          {@const o = other(c)}
          {@const muted = app.isMuted(c.id)}
          <div class="drow-w">
            <button class="drow" class:on={app.conv === c.id} class:unread={c.unread > 0 && !muted} class:muted
              aria-current={app.conv === c.id ? 'true' : undefined} onclick={() => { picking = false; app.openConv(c.id) }}
              oncontextmenu={(e) => openMenu(e, convMenu(c), app.convName(c))}
              aria-label="{app.convName(c)}{c.unread ? `, ${c.unread} non lus` : ''}{muted ? ', en sourdine' : ''}">
              {#if o}<Avatar name={o.display_name} seed={o.id} size={38} border={0} dot="1" />
              {:else}<Avatar name={app.convName(c)} seed={c.id} size={38} border={0} />{/if}
              <span class="dt">
                <span class="dn"><b>{app.convName(c)}</b>{#if app.isPinned(c.id)}<Icon name="pin" size={12} />{/if}{#if muted}<Icon name="belloff" size={13} />{/if}</span>
                <span class="dp">{preview(c)}</span>
              </span>
              <span class="dm">
                <small>{when(c.last_message?.created_at)}</small>
                {#if c.unread}<span class="dbadge" class:quiet={muted}>{c.unread > 99 ? '99+' : c.unread}</span>{/if}
              </span>
            </button>
            <button class="dmore" onclick={(e) => openMenu(e.currentTarget, convMenu(c), app.convName(c))} aria-label="Options de {app.convName(c)}" aria-haspopup="menu"><Icon name="dots" size={18} /></button>
          </div>
        {/each}
      </div>
    </nav>

    <div class="card flat chat">
      {#if picking}
        <div class="pick scr" role="dialog" aria-label="Nouvelle discussion">
          <div class="pk-head">
            <h1>Nouvelle discussion</h1>
            <button class="nb" onclick={() => (picking = false)} aria-label="Fermer"><Icon name="x" /></button>
          </div>
          <p class="pk-hint">Choisis une personne pour une discussion privée, ou plusieurs pour un groupe.</p>
          <label class="sr" for="pk-q">Chercher un ami</label>
          <input id="pk-q" class="field" bind:value={pickQ} placeholder="Chercher un ami…" autocomplete="off">
          <div class="pk-list">
            {#each pickList as f (f.id)}
              {@const on = picked.includes(f.id)}
              <button class="pk-row" class:on role="checkbox" aria-checked={on} onclick={() => (picked = on ? picked.filter((x) => x !== f.id) : [...picked, f.id])}>
                <span class="pk-box">{#if on}<Icon name="check" size={15} sw={3} />{/if}</span>
                <Avatar name={f.display_name} seed={f.id} size={34} border={0} dot="1" />
                <span class="pk-n"><b>{f.display_name}</b><small>@{f.username}</small></span>
              </button>
            {:else}
              <p class="pk-hint">{app.friends.friends.length ? 'Personne ne correspond.' : "Tu n'as pas encore d'amis sur Fiscord."}</p>
            {/each}
          </div>
          {#if pickErr}<p role="alert" style="margin:0;color:var(--danger);font-size:13px">{pickErr}</p>{/if}
          <div class="pk-foot">
            <button class="btn" onclick={() => { app.friendTab = 'add'; app.go('ami') }} style="background:var(--surface2);color:var(--text)">Ajouter un ami</button>
            <span style="flex:1"></span>
            <button class="btn" onclick={startChat} disabled={!picked.length} style="background:var(--accent);color:var(--on-accent);opacity:{picked.length ? 1 : 0.5}">
              {picked.length > 1 ? `Créer le groupe (${picked.length})` : 'Écrire'}
            </button>
          </div>
        </div>
      {:else if conv}
        <div class="chead" style="display:flex;align-items:center;gap:10px;padding:10px 12px 10px 16px;border-bottom:1px solid var(--border);flex-wrap:wrap;position:relative">
          <h1 style="margin:0;font:700 18px 'Space Grotesk',sans-serif;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{app.convName(conv)}</h1>
          <span class="cmem" style="display:flex;margin-left:6px">
            {#each conv.members.slice(0, 8) as m (m.id)}
              <span title={m.display_name} style="margin-left:-6px"><Avatar name={m.display_name} seed={m.id} size={26} font={10} dot={app.online[m.id] ? '#5fd08a' : ''} /></span>
            {/each}
            {#if conv.members.length > 8}<span style="margin-left:4px;font-size:12px;color:var(--muted)">+{conv.members.length - 8}</span>{/if}
          </span>
          <div style="flex:1"></div>
          {#if app.cut}<span role="status" style="font-size:12px;font-weight:600;color:var(--accent)">Reconnexion…</span>{/if}
          <button class="nb" onclick={() => { app.searchScope = conv.id; app.search = true }} aria-label="Chercher dans cette discussion" data-tip="Chercher ici"><Icon name="search" size={18} /></button>
          <button class="nb" class:muted-on={app.isMuted(conv.id)} onclick={(e) => openMenu(e.currentTarget, muteEntries(conv.id), 'Notifications')} aria-haspopup="menu"
            aria-label={app.isMuted(conv.id) ? `En sourdine ${app.muteLabel(conv.id)}` : 'Rendre muet'} data-tip={app.isMuted(conv.id) ? `Muet ${app.muteLabel(conv.id)}` : 'Rendre muet'}>
            <Icon name={app.isMuted(conv.id) ? 'belloff' : 'bell'} size={18} />
          </button>
          <div use:layer={{ open: pinsOpen, close: () => (pinsOpen = false) }} style="position:relative">
            <button class="nb" class:on={pinsOpen} onclick={() => (pinsOpen = !pinsOpen)} aria-expanded={pinsOpen} aria-label="Messages épinglés" title="Messages épinglés"><Icon name="pin" size={18} /></button>
            {#if pinsOpen}<div style="position:absolute;right:0;top:48px;z-index:20"><Pins convId={conv.id} onclose={() => (pinsOpen = false)} /></div>{/if}
          </div>
          {#if !here}
            <button class="btn" class:ringing={inside.length > 0} onclick={() => app.joinCall(conv.id)} disabled={app.joining === conv.id}
              aria-label={inside.length ? `Rejoindre l'appel (${inside.length} dedans)` : 'Appeler'}
              style="background:{inside.length ? '#23854f' : 'var(--accent)'};color:{inside.length ? '#fff' : 'var(--on-accent)'};display:flex;align-items:center;gap:8px">
              <Icon name="phone" size={18} sw={2.2} /><span class="hide-sm">{app.joining === conv.id ? 'Connexion…' : inside.length ? `Rejoindre (${inside.length})` : 'Appeler'}</span>
            </button>
          {/if}
          {#if canManage}
            <!-- Se referme au clic à côté, avec Échap, et après un choix. -->
            <span style="display:contents" use:dismiss={{ open: menu, close: () => (menu = false) }}>
              <button class="nb" onclick={() => (menu = !menu)} aria-expanded={menu} aria-label="Options du groupe" title="Options du groupe" style="font-size:20px;font-weight:700">⋯</button>
              {#if menu}
                <div class="card flat msg" style="position:absolute;right:12px;top:calc(100% + 6px);z-index:6;padding:8px;display:flex;flex-direction:column;gap:4px;min-width:220px;box-shadow:0 16px 36px rgba(0,0,0,.45)">
                  <button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => { renaming = conv.name ?? ''; panel = 'rename'; menu = false }}>Renommer le groupe</button>
                  <button class="tab" style="justify-content:flex-start;color:var(--text)" onclick={() => { adding = []; panel = 'add'; menu = false }}>Ajouter des amis</button>
                  <button class="tab" style="justify-content:flex-start;color:var(--danger)" onclick={doLeave}>Quitter le groupe</button>
                </div>
              {/if}
            </span>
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
        {#if err}<p role="alert" style="margin:0;padding:8px 14px;font-size:13px;color:var(--danger)">{err}</p>{/if}
        {#if here}<CallView />{/if}
        <ChatPanel convId={conv.id} />
      {:else}
        <div class="scr" style="margin:auto;padding:24px;max-width:420px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center">
          <div aria-hidden="true" style="width:84px;height:84px;border-radius:26px;background:var(--surface2);display:grid;place-items:center;color:var(--accent)"><Icon name="chat" size={40} /></div>
          {#if app.convs.length}
            <h1 style="margin:0;font:700 22px 'Space Grotesk',sans-serif">Ouverture…</h1>
          {:else if app.friends.friends.length}
            <h1 style="margin:0;font:700 22px 'Space Grotesk',sans-serif">Pas encore de discussion</h1>
            <p style="margin:0;color:var(--muted);font-size:14px;line-height:1.5">Écris à un ami, ou crée un groupe avec plusieurs amis.</p>
            <button class="btn" onclick={openPicker} style="background:var(--accent);color:var(--on-accent)">Nouvelle discussion</button>
          {:else}
          <h1 style="margin:0;font:700 22px 'Space Grotesk',sans-serif">T'as personne pour l'instant</h1>
          <p style="margin:0;color:var(--muted);font-size:14px;line-height:1.5">Ajoute un ami avec son pseudo, ou donne-lui le tien. Dès qu'il accepte, vous pourrez discuter ici.</p>
          <button class="btn" onclick={copyMe} style="background:var(--surface2);color:var(--text);font-family:'JetBrains Mono',monospace">{copied ? 'Copié !' : '@' + (app.me?.username ?? '') + ' · copier'}</button>
          <button class="btn" onclick={() => { app.friendTab = 'add'; app.go('ami') }} style="background:var(--accent);color:var(--on-accent)">Ajouter un ami</button>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</section>

<style>
  .dlist{width:264px;flex-shrink:0;display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);overflow:hidden}
  .dl-head{display:flex;align-items:center;justify-content:space-between;padding:8px 8px 4px 14px}
  .dl-head h2{margin:0;font:700 12px Inter,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  .dl-new{border:1px dashed var(--muted)}
  .dl-rows{flex:1;min-height:0;overflow-y:auto;padding:4px 6px 8px;display:flex;flex-direction:column;gap:2px}
  .drow-w{position:relative}
  .drow{width:100%;display:flex;align-items:center;gap:10px;padding:7px 8px;border:0;border-radius:12px;background:transparent;color:var(--text);text-align:left;cursor:pointer;font:500 14px Inter,sans-serif;transition:background .15s}
  .drow:hover{background:color-mix(in srgb,var(--text) 6%,transparent)}
  .drow.on{background:color-mix(in srgb,var(--accent) 16%,var(--surface2))}
  .dt{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
  .dn{display:flex;align-items:center;gap:5px;min-width:0;color:var(--muted)}
  .dn b{font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dp{font-size:13px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .unread .dn b{font-weight:800}
  .unread .dp{color:var(--text)}
  .muted .dn b,.muted .dp{opacity:.6}
  .dm{display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0}
  .dm small{font-size:12px;color:var(--muted)}
  .dbadge{min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--accent);color:var(--on-accent);font:700 12px Inter,sans-serif;display:grid;place-items:center}
  .dbadge.quiet{background:var(--surface2);color:var(--muted)}
  .dmore{position:absolute;right:6px;top:50%;margin-top:-17px;width:34px;height:34px;border:0;border-radius:10px;background:var(--surface2);color:var(--text);display:grid;place-items:center;cursor:pointer;opacity:0;pointer-events:none;transition:opacity .15s}
  .drow-w:hover .dmore,.dmore:focus-visible,.drow:focus-visible+.dmore{opacity:1;pointer-events:auto}
  .drow-w:hover .dm{visibility:hidden}
  .muted-on{color:var(--accent)}
  /* Nouvelle discussion */
  .pick{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;padding:16px;max-width:560px;width:100%;margin:0 auto}
  .pk-head{display:flex;align-items:center;justify-content:space-between}
  .pk-head h1{margin:0;font:700 20px 'Space Grotesk',sans-serif}
  .pk-hint{margin:0;color:var(--muted);font-size:14px}
  .pk-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:2px}
  .pk-row{display:flex;align-items:center;gap:10px;min-height:52px;padding:6px 8px;border:0;border-radius:12px;background:transparent;color:var(--text);text-align:left;cursor:pointer;font:500 14px Inter,sans-serif}
  .pk-row:hover{background:color-mix(in srgb,var(--text) 6%,transparent)}
  .pk-row.on{background:color-mix(in srgb,var(--accent) 14%,transparent)}
  .pk-box{width:24px;height:24px;flex-shrink:0;border-radius:7px;border:2px solid var(--muted);display:grid;place-items:center;color:var(--on-accent)}
  .pk-row.on .pk-box{background:var(--accent);border-color:var(--accent)}
  .pk-n{display:flex;flex-direction:column;min-width:0}
  .pk-n small{color:var(--muted);font-size:12px}
  .pk-foot{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  @media (hover:none){
    .dmore{display:none}
    .drow-w:hover .dm{visibility:visible}
  }
  /* Téléphone : une rangée qui défile, avatar + prénom en dessous. Appui long = options. */
  @media (max-width:760px){
    .dlist{width:auto;flex:0 0 auto;flex-direction:row;align-items:center;border-radius:16px}
    .dl-head{padding:0 0 0 8px}
    .dl-head h2{display:none}
    .dl-new{width:48px;height:48px}
    .dl-rows{flex-direction:row;overflow-x:auto;overflow-y:hidden;padding:6px 8px;gap:4px}
    .drow{flex-direction:column;width:68px;gap:3px;padding:4px 2px;position:relative}
    .dt{align-items:center;width:100%}
    .dn{justify-content:center;width:100%}
    .dn b{font-size:12px;font-weight:600}
    .dn :global(svg){display:none}
    .dp{display:none}
    .dm{position:absolute;top:0;right:6px}
    .dm small{display:none}
    .dbadge{min-width:18px;height:18px;font-size:11px;box-shadow:0 0 0 2px var(--surface)}
    .dmore{display:none}
    /* En-tête sur une seule ligne : le nom se coupe avec « … » plutôt que de pousser les boutons à la ligne. */
    .chead{flex-wrap:nowrap!important;gap:2px!important;padding:6px 6px 6px 14px!important}
    .chead > :global(*){flex-shrink:0}
    .chead > h1{flex-shrink:1;margin-right:auto!important}
    .chead > .cmem{display:none!important}
  }
</style>