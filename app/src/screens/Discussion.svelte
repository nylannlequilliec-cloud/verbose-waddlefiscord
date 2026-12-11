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
          {#if app.cut}<span role="status" style="font-size:12px;font-weight:600;color:var(--accent)">Reconnexion…</span>{/if}
          <div use:layer={{ open: pinsOpen, close: () => (pinsOpen = false) }} style="position:relative">
            <button class="nb" class:on={pinsOpen} onclick={() => (pinsOpen = !pinsOpen)} aria-expanded={pinsOpen} aria-label="Messages épinglés" title="Messages épinglés"><Icon name="pin" size={18} /></button>
            {#if pinsOpen}<div style="position:absolute;right:0;top:48px;z-index:20"><Pins convId={conv.id} onclose={() => (pinsOpen = false)} /></div>{/if}
          </div>
          {#if !here}
            <button class="btn" class:ringing={inside.length > 0} onclick={() => app.joinCall(conv.id)} disabled={app.joining === conv.id}
              aria-label={inside.length ? `Rejoindre l'appel (${inside.length} dedans)` : 'Appeler'}
              style="background:{inside.length ? '#2f9e5c' : 'var(--accent)'};color:#fff;display:flex;align-items:center;gap:8px">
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
          {#if app.friends.friends.length}
            <h1 style="margin:0;font:700 22px 'Space Grotesk',sans-serif">Aucune discussion</h1>
            <p style="margin:0;color:var(--muted);font-size:14px;line-height:1.5">Coche un ou plusieurs contacts dans l'onglet Appels, puis « Message » ou « Groupe ».</p>
            <button class="btn" onclick={() => app.go('con')} style="background:var(--accent);color:var(--on-accent)">Démarrer une discussion</button>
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
