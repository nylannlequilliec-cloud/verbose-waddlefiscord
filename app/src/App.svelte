<script lang="ts">
  import { app } from './lib/store.svelte'
  import { KEYS } from './lib/theme'
  import Header from './components/Header.svelte'
  import CallDock from './components/CallDock.svelte'
  import Login from './components/Login.svelte'
  import Discussion from './screens/Discussion.svelte'
  import Contacts from './screens/Contacts.svelte'
  import Communautes from './screens/Communautes.svelte'
  import Profil from './screens/Profil.svelte'
  import Parametres from './screens/Parametres.svelte'

  let booting = $state(!!app.token)
  let bootErr = $state('')

  $effect(() => {
    if (!app.token) return
    app.resume().catch((e) => (bootErr = (e as Error).message)).finally(() => (booting = false))
  })

  const rootVars = $derived(
    KEYS.map((k) => `--${k}:${app.look.theme[k]}`).join(';') +
      `;--ease:cubic-bezier(${app.look.bz.join(',')});--spd:${app.prefs.anim ? app.look.spd : 0.001}`,
  )
</script>

<div class:noanim={!app.prefs.anim} class:nofocus={!app.prefs.focusRing} class:big={app.prefs.bigTargets}
  style="{rootVars};height:100dvh;min-height:480px;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);display:flex;flex-direction:column;background:var(--bg);color:var(--text);font-family:Inter,system-ui,sans-serif;overflow:hidden;position:relative;transition:background .4s,color .4s">
  {#if app.me}
    <Header />
    <CallDock />
    <main class="main" style="flex:1;min-height:0;overflow:auto;padding:16px 16px 100px;position:relative;zoom:{app.prefs.scale / 100}">
      {#key app.screen}
        {#if app.screen === 'dis'}<Discussion />
        {:else if app.screen === 'con'}<Contacts />
        {:else if app.screen === 'com'}<Communautes />
        {:else if app.screen === 'pro'}<Profil />
        {:else}<Parametres />{/if}
      {/key}
    </main>
  {:else if booting}
    <div style="flex:1;display:grid;place-items:center;color:var(--muted)">Connexion…</div>
  {:else}
    {#if bootErr}<p role="alert" style="margin:12px auto 0;color:#ff8a8a;font-size:13px">{bootErr}</p>{/if}
    <Login />
  {/if}
</div>
