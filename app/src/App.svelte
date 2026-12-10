<script lang="ts">
  import { app } from './lib/store.svelte'
  import { KEYS, isLight } from './lib/theme'
  import Header from './components/Header.svelte'
  import CallDock from './components/CallDock.svelte'
  import Ring from './components/Ring.svelte'
  import WinCtl, { desktopApp } from './components/WinCtl.svelte'
  import { updater } from './lib/update.svelte'
  import Login from './components/Login.svelte'
  import Discussion from './screens/Discussion.svelte'
  import Contacts from './screens/Contacts.svelte'
  import Communautes from './screens/Communautes.svelte'
  import Profil from './screens/Profil.svelte'
  import Parametres from './screens/Parametres.svelte'

  updater.start()
  let booting = $state(!!app.token)
  let bootErr = $state('')

  async function boot() {
    booting = true; bootErr = ''
    try { await app.resume() } catch (e) { if (app.token) bootErr = (e as Error).message } finally { booting = false }
  }
  if (app.token) boot()

  const light = $derived(isLight(app.look.theme.bg))
  const rootVars = $derived(
    KEYS.map((k) => `--${k}:${app.look.theme[k]}`).join(';') +
      `;--ease:cubic-bezier(${app.look.bz.join(',')});--spd:${app.prefs.anim ? app.look.spd : 0.001}` +
      `;--danger:${light ? '#b42318' : '#ff8a8a'};--ok:${light ? '#17713f' : '#5fd08a'};--radius:${app.prefs.radius}px`,
  )
</script>

<div class:noanim={!app.prefs.anim} class:nofocus={!app.prefs.focusRing} class:big={app.prefs.bigTargets}
  style="{rootVars};height:var(--vh,100dvh);display:flex;flex-direction:column;background:var(--bg);color:var(--text);font-family:Inter,system-ui,sans-serif;overflow:hidden;position:relative;transition:background .4s,color .4s;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);padding-left:env(safe-area-inset-left);padding-right:env(safe-area-inset-right)">
  {#if !app.me && desktopApp}
    <!-- Pas de barre du haut avant la connexion : bande pour déplacer la fenêtre + boutons. -->
    <div data-tauri-drag-region style="height:48px;flex-shrink:0;display:flex;justify-content:flex-end;align-items:center;padding:0 10px"><WinCtl /></div>
  {/if}
  {#if app.me}
    <Header />
    <CallDock />
    <main class="main" class:fill={app.screen === 'dis' || (app.screen === 'com' && app.guilds.length > 0)} style="flex:1;min-height:0;overflow:auto;padding:16px 16px 100px;position:relative;zoom:{app.prefs.scale / 100}">
      {#key app.screen}
        {#if app.screen === 'dis'}<Discussion />
        {:else if app.screen === 'con'}<Contacts />
        {:else if app.screen === 'com'}<Communautes />
        {:else if app.screen === 'pro'}<Profil />
        {:else}<Parametres />{/if}
      {/key}
    </main>
    <Ring />
    {#if app.toastMsg}<div style="position:absolute;left:0;right:0;bottom:calc(20px + env(safe-area-inset-bottom));display:flex;justify-content:center;z-index:40;pointer-events:none"><div role="status" class="msg" style="padding:10px 16px;border-radius:12px;background:var(--surface2);border:1px solid var(--border);box-shadow:0 12px 30px rgba(0,0,0,.4);font-size:14px;font-weight:600">{app.toastMsg}</div></div>{/if}
  {:else if booting}
    <div style="flex:1;display:grid;place-items:center;color:var(--muted)">Connexion…</div>
  {:else if bootErr && app.token}
    <div style="flex:1;display:grid;place-items:center;padding:20px">
      <div class="card flat scr" style="width:min(400px,100%);padding:24px;display:flex;flex-direction:column;gap:12px;text-align:center">
        <h1 style="margin:0;font:700 22px 'Space Grotesk',sans-serif">Pas de connexion</h1>
        <p role="alert" style="margin:0;color:var(--muted);font-size:14px">{bootErr}</p>
        <button class="btn" onclick={boot} style="background:var(--accent);color:var(--on-accent)">Réessayer</button>
        <button class="btn" onclick={() => { app.forget(); bootErr = '' }} style="background:var(--surface2);color:var(--text)">Changer de compte ou de serveur</button>
      </div>
    </div>
  {:else}
    <Login />
  {/if}
</div>
