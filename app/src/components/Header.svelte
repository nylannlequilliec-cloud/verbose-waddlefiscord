<script lang="ts">
  import { app } from '../lib/store.svelte'
  import Icon from './Icon.svelte'
  import WinCtl from './WinCtl.svelte'
  import { updater } from '../lib/update.svelte'
  import { askPermission } from '../lib/notify'
  import { ini, col } from '../lib/util'

  const ST = { on: ['#5fd08a', 'En ligne'], away: ['#f2c14e', 'Absent'], dnd: ['#e5484d', 'Ne pas déranger'] } as const
  let q = $state('')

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
  let qIn = $state<HTMLInputElement>()
  // Recherche ouverte : le curseur est tout de suite dans le champ.
  $effect(() => { if (app.search) { q = ''; setTimeout(() => qIn?.focus(), 30) } })
  function outside(e: PointerEvent) {
    const t = e.target as HTMLElement
    if ((app.search || app.prof) && !t.closest('.drop') && !t.closest('.hright')) { app.search = false; app.prof = false }
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') { app.search = false; app.prof = false }
    // Ctrl+K : recherche rapide (comme Discord).
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); app.search = !app.search; app.prof = false }
  }
  /** Entrée dans la recherche : ouvre le premier résultat. */
  function enter(e: KeyboardEvent) {
    if (e.key === 'Enter' && results[0]) { results[0].go(); app.search = false }
  }
</script>

<svelte:window onpointerdown={outside} onkeydown={key} />

<header data-tauri-drag-region style="position:relative;height:64px;flex-shrink:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:16px;padding:0 20px;background:var(--surface);border-bottom:1px solid var(--border);z-index:12;transition:background .4s">
  <nav data-tauri-drag-region aria-label="Navigation principale" class="stack" style="perspective:600px">
    <div data-tauri-drag-region class="grp hg" class:hide={app.alt} inert={app.alt}>
      <button class="tab" class:on={app.screen === 'dis'} aria-current={app.screen === 'dis' ? 'page' : undefined} onclick={() => app.go('dis')} aria-label="Discussion{app.totalUnread ? `, ${app.totalUnread} non lus` : ''}" title="Discussion"><Icon name="chat" size={22} />{#if app.totalUnread}<span class="badge">{app.totalUnread > 99 ? '99+' : app.totalUnread}</span>{/if}</button>
      <button class="tab" class:on={app.screen === 'con'} aria-current={app.screen === 'con' ? 'page' : undefined} onclick={() => app.go('con')} aria-label="Contacts et appels{app.friends.incoming.length ? `, ${app.friends.incoming.length} demandes d'ami` : ''}" title="Contacts & appels"><Icon name="phone" size={22} />{#if app.friends.incoming.length}<span class="badge">{app.friends.incoming.length}</span>{/if}</button>
      <button class="tab" class:on={app.screen === 'com'} onclick={() => app.go('com')} aria-label="Communautés{app.guildUnread ? ', non lu' : ''}" aria-current={app.screen === 'com' ? 'page' : undefined} title="Communautés"><Icon name="coms" size={22} />{#if app.guildUnread && app.screen !== 'com'}<span class="badge" style="min-width:12px;height:12px;padding:0;top:2px;right:2px"></span>{/if}</button>
    </div>
    <div data-tauri-drag-region class="grp hg" class:hide={!app.alt} inert={!app.alt}>
      <button class="tab" class:on={app.screen === 'pro'} onclick={() => app.go('pro')} aria-label="Profil et thèmes" title="Profil & thèmes"><Icon name="palette" size={22} /></button>
      <button class="tab" onclick={() => { app.prefs.notifs = !app.prefs.notifs; if (app.prefs.notifs) askPermission(); app.toast(app.prefs.notifs ? 'Notifications activées' : 'Notifications coupées') }} aria-pressed={app.prefs.notifs} aria-label="Notifications {app.prefs.notifs ? 'activées' : 'coupées'}" title="Notifications {app.prefs.notifs ? 'activées' : 'coupées'} (clic pour changer)" style="opacity:{app.prefs.notifs ? 1 : 0.5}"><Icon name="bell" size={22} /></button>
      <button class="tab" class:on={app.screen === 'set'} onclick={() => app.go('set')} aria-label="Paramètres" title="Paramètres"><Icon name="gear" size={22} /></button>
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
    </button>
    <button class="nb" onclick={() => { app.prof = !app.prof; app.search = false }} aria-label="Profil et statut" title="Profil">
      <span class:halo={app.look.deco === 'halo'} style="position:relative;width:34px;height:34px;border-radius:50%">
        {#if app.look.deco === 'neon' && app.prefs.anim}<span class="neon"></span>{/if}
        <span style="position:relative;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:13px;background:#c9cddb;color:#0d0e12;border:2px solid var(--surface)">{ini(myName)}</span>
        <span style="position:absolute;right:-2px;bottom:-2px;width:12px;height:12px;border-radius:50%;border:2px solid var(--surface);background:{app.link === 'on' ? ST[app.status][0] : '#6b7080'};transition:background .3s"></span>
      </span>
    </button>
    <WinCtl />
  </div>
</header>

<style>
  .upd{background:#2f9e5c!important;color:#fff!important;animation:ringp 2s infinite}
  .upd:hover{transform:scale(1.08)}
  /* Décoration néon : rotation sur sa propre couche (pas de recalcul de style), en pause quand la fenêtre est en arrière-plan. */
  .neon{will-change:transform}
  :global(:root.idle) .neon,:global(:root.idle) .upd{animation-play-state:paused}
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

<div class="drop" class:on={app.prof} inert={!app.prof} style="position:absolute;top:70px;right:14px;width:240px;background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:12px;box-shadow:0 18px 40px rgba(0,0,0,.5);z-index:21;display:flex;flex-direction:column;gap:4px">
  <p style="margin:0 0 6px;font-size:13px;color:var(--muted)">Ton statut <span style="font-size:11px">(« Ne pas déranger » coupe sons et notifications ; les autres ne le voient pas encore)</span></p>
  {#each Object.entries(ST) as [k, [color, label]] (k)}
    <button class="tab" onclick={() => { app.status = k as 'on'; app.prof = false }} style="justify-content:flex-start;background:{app.status === k ? 'var(--surface2)' : 'transparent'};color:var(--text)">
      <span style="width:10px;height:10px;border-radius:50%;background:{color}"></span>{label}
    </button>
  {/each}
  <button class="btn" onclick={() => app.go('pro')} style="margin-top:6px;background:var(--accent);color:var(--on-accent)">Modifier le profil</button>
  <button class="btn" onclick={() => app.logout()} style="background:var(--surface2);color:var(--text);display:flex;align-items:center;justify-content:center;gap:8px"><Icon name="logout" size={18} />Se déconnecter</button>
</div>
