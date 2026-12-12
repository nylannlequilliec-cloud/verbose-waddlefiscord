<script lang="ts">
  import { app } from './lib/store.svelte'
  import { KEYS, isLight, saturate, mix, gradCss } from './lib/theme'
  import ProfileCard from './components/ProfileCard.svelte'
  // Police « dyslexie » : chargée seulement si l'option est activée.
  $effect(() => { if (app.prefs.dyslexia) import('@fontsource/opendyslexic/400.css') })
  // Paramètres (éditeur de profil, dégradés, studio…) : chargés à la première ouverture.
  const loadSettings = () => import('./screens/Parametres.svelte')
  let settingsMod = $state<Awaited<ReturnType<typeof loadSettings>> | null>(null)
  $effect(() => { if ((app.screen === 'set' || app.screen === 'pro') && !settingsMod) loadSettings().then((m) => (settingsMod = m)) })
  import Header from './components/Header.svelte'
  import CallDock from './components/CallDock.svelte'
  import Ring from './components/Ring.svelte'
  import WinCtl, { desktopApp } from './components/WinCtl.svelte'
  import { updater } from './lib/update.svelte'
  import Login from './components/Login.svelte'
  import Discussion from './screens/Discussion.svelte'
  import Appels from './screens/Appels.svelte'
  import Amis from './screens/Amis.svelte'
  import Communautes from './screens/Communautes.svelte'

  import Skeleton from './components/Skeleton.svelte'
  import Confirm from './components/Confirm.svelte'
  import PopMenu from './components/PopMenu.svelte'
  // Paramètres d'un serveur / d'un salon (plein écran) : chargés à la première ouverture.
  const loadGs = () => import('./components/ServerSettings.svelte')
  const loadCs = () => import('./components/ChannelSettings.svelte')
  let gsMod = $state<Awaited<ReturnType<typeof loadGs>> | null>(null)
  let csMod = $state<Awaited<ReturnType<typeof loadCs>> | null>(null)
  $effect(() => { if (app.guildSettings && !gsMod) loadGs().then((m) => (gsMod = m)) })
  $effect(() => { if (app.chanSettings && !csMod) loadCs().then((m) => (csMod = m)) })

  updater.start()
  // Session enregistrée : on réaffiche tout de suite la dernière session (cache), le serveur suit derrière.
  app.hydrate()
  let booting = $state(!!app.token && !app.me)
  let bootErr = $state('')

  async function boot() {
    if (!app.me) booting = true
    bootErr = ''
    try { await app.resume() } catch (e) { if (app.token) bootErr = (e as Error).message } finally { booting = false }
  }
  if (app.token) boot()
  // Le squelette de démarrage (index.html, visible avant le code) part en fondu dès qu'il y a mieux à montrer.
  $effect(() => {
    if (booting) return
    const el = document.getElementById('boot')
    if (!el) return
    el.classList.add('out')
    setTimeout(() => el.remove(), 400)
  })

  const light = $derived(isLight(app.look.theme.bg))
  /** Thème + réglages d'apparence (saturation, contraste élevé, dégradés, taille du texte…). */
  const theme = $derived.by(() => {
    const f = app.prefs.sat / 100
    const t = Object.fromEntries(KEYS.map((k) => [k, k === 'radius' ? app.look.theme[k] : saturate(app.look.theme[k], f)])) as Record<string, string>
    if (app.prefs.highContrast) {
      t.muted = mix(t.muted, t.text, 0.45); t.border = mix(t.border, t.text, 0.35); t.field = mix(t.field, t.text, 0.4)
    }
    return t
  })
  const rootVars = $derived(
    KEYS.map((k) => `--${k}:${theme[k]}`).join(';') +
      `;--ease:cubic-bezier(${app.look.bz.join(',')});--spd:${app.prefs.anim ? app.look.spd * (app.prefs.reduceMotion ? 0.6 : 1) : 0.001}` +
      `;--danger:${light ? '#b42318' : '#ff8a8a'};--ok:${light ? '#17713f' : '#5fd08a'};--radius:${app.prefs.radius}px` +
      `;--accent-bg:${app.prefs.accentGrad ? gradCss(app.look.accentG) : 'var(--accent)'};--nav-bg:${app.prefs.navGrad ? gradCss(app.look.navG) : 'var(--surface)'}` +
      `;--chat-fs:${app.prefs.fontSize}px;--msg-gap:${app.prefs.msgGap}px` +
      // Copies opaques (les panneaux deviennent transparents sur un fond en dégradé ou une image).
      `;--surface-o:${theme.surface};--surface2-o:${theme.surface2};--glassy:${app.prefs.panelAlpha / 100}`,
  )
  /** Fond en dégradé ou image : comme Discord, le fond couvre toute l'app et les panneaux le laissent voir. */
  const tint = $derived(app.prefs.bgMode === 'gradient' || (app.prefs.bgMode === 'image' && !!app.bgImg))
  /** Voile de la couleur du fond par-dessus le dégradé : il devient sombre et doux (ou clair en thème clair). */
  const veil = $derived(`color-mix(in srgb,var(--bg) ${app.prefs.bgDim}%,transparent)`)
  const bgLayer = $derived(app.prefs.bgMode === 'gradient' ? `linear-gradient(${veil},${veil}),${gradCss(app.look.bgGrad)}`
    : app.prefs.bgMode === 'image' && app.bgImg ? `linear-gradient(color-mix(in srgb,var(--bg) 55%,transparent),color-mix(in srgb,var(--bg) 55%,transparent)),center/cover no-repeat url("${app.bgImg}")` : '')
</script>

<div class="fz" class:noanim={!app.prefs.anim} class:nofocus={!app.prefs.focusRing} class:big={app.prefs.bigTargets}
  class:dense={app.prefs.density === 'compact'} class:flatmsg={!app.prefs.bubbles} class:glass={app.prefs.glass} class:calm={app.prefs.reduceMotion}
  class:dys={app.prefs.dyslexia} class:ul={app.prefs.underline} class:agrad={app.prefs.accentGrad} class:tint class:navg={app.prefs.navGrad}
  style="{rootVars};isolation:isolate;height:var(--vh,100dvh);display:flex;flex-direction:column;background:var(--bg);color:var(--text);font-family:Inter,system-ui,sans-serif;overflow:hidden;position:relative;transition:background .4s,color .4s;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);padding-left:env(safe-area-inset-left);padding-right:env(safe-area-inset-right)">
  {#if bgLayer}<div class="appbg" aria-hidden="true" style="background:{bgLayer}"></div>{/if}
  {#if !app.me && desktopApp}
    <!-- Pas de barre du haut avant la connexion : bande pour déplacer la fenêtre + boutons. -->
    <div data-tauri-drag-region style="height:48px;flex-shrink:0;display:flex;justify-content:flex-end;align-items:center;padding:0 10px"><WinCtl /></div>
  {/if}
  {#if app.me}
    <!-- Clavier : premier arrêt Tab, saute directement au champ de message. -->
    <button class="skip" onclick={() => document.getElementById('fz-msg')?.focus()}>Aller au champ de message</button>
    <Header />
    <CallDock />
    <main class="main" class:fill={app.screen === 'dis' || (app.screen === 'com' && app.guilds.length > 0)} style="flex:1;min-height:0;overflow:auto;padding:16px 16px 100px;position:relative;zoom:{app.prefs.scale / 100}">
      {#key app.screen}
        {#if app.screen === 'dis'}<Discussion />
        {:else if app.screen === 'con'}<Appels />
        {:else if app.screen === 'ami'}<Amis />
        {:else if app.screen === 'com'}<Communautes />
        {:else if settingsMod}<settingsMod.default />{:else}<div class="card flat" style="max-width:900px;margin:0 auto;padding:20px"><Skeleton kind="page" n={7} label="Chargement des paramètres" /></div>{/if}
      {/key}
    </main>
    {#if app.guildSettings && gsMod}<gsMod.default />{/if}
    {#if app.chanSettings && csMod}<csMod.default />{/if}
    <Ring />
    <ProfileCard />
    <Confirm />
    <PopMenu />
    {#if app.toastMsg}<div style="position:absolute;left:0;right:0;bottom:calc(20px + env(safe-area-inset-bottom));display:flex;justify-content:center;z-index:40;pointer-events:none"><div role="status" class="msg" style="padding:10px 16px;border-radius:12px;background:var(--surface2);border:1px solid var(--border);box-shadow:0 12px 30px rgba(0,0,0,.4);font-size:14px;font-weight:600">{app.toastMsg}</div></div>{/if}
  {:else if booting}
    <!-- Le squelette de démarrage (index.html) reste affiché par-dessus. -->
    <div style="flex:1" role="status" aria-label="Connexion…"></div>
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

<style>
  .skip{position:absolute;left:12px;top:-60px;z-index:90;height:40px;padding:0 14px;border:0;border-radius:10px;background:var(--accent);color:var(--on-accent);font:600 14px Inter,sans-serif;cursor:pointer}
  .skip:focus-visible{top:12px}
  .appbg{position:absolute;inset:0;z-index:-1;pointer-events:none;animation:bgin calc(.8s*var(--spd)) var(--ease) both}
  @keyframes bgin{from{opacity:0;transform:scale(1.04)}to{opacity:1;transform:none}}
  /* Accent en dégradé : onglets, interrupteurs, boutons d'accent. */
  :global(.agrad .tab.on),:global(.agrad .nb.on),:global(.agrad .pill.on),:global(.agrad .seg.on),:global(.agrad .sw.on),:global(.agrad [style*="background:var(--accent)"]){background:var(--accent-bg)!important}
  /* Messages : taille du texte, espacement, densité, style à plat. */
  :global(.fz .msgs .bub){font-size:var(--chat-fs)!important}
  :global(.fz .msgs .bub.big){font-size:calc(var(--chat-fs) * 2.6)!important}
  :global(.fz .msgs){gap:var(--msg-gap)!important}
  :global(.dense .msgs .bub){padding:4px 10px!important;line-height:1.35!important}
  :global(.dense .msgs .mrow.first){margin-top:3px!important}
  :global(.flatmsg .msgs .bub){background:transparent!important;border-color:transparent!important;color:var(--text)!important;padding-left:2px!important;padding-right:2px!important}
  :global(.flatmsg .msgs .me){flex-direction:row!important}
  :global(.flatmsg .msgs .me .mcol){align-items:flex-start!important}
  :global(.flatmsg .msgs .me>span:first-child){display:block!important}
  /* Fond en dégradé / image (façon Discord) : le fond couvre tout, les panneaux sont des voiles sombres
     transparents par-dessus. Tout est teinté pareil, sans cadre de couleur vive autour des panneaux.
     Les menus et fenêtres flottantes restent presque opaques (lisibles par-dessus le contenu). */
  :global(.tint:not(.navg) header){background:color-mix(in srgb,var(--bg) calc(var(--glassy)*100%),transparent)!important;border-bottom-color:color-mix(in srgb,var(--text) 7%,transparent)!important}
  :global(.tint .main){--surface:color-mix(in srgb,var(--surface-o) calc(var(--glassy)*100%),transparent);--surface2:color-mix(in srgb,var(--surface2-o) calc(var(--glassy)*100% + 12%),transparent);--border:color-mix(in srgb,var(--text) 8%,transparent)}
  :global(.tint .main .field),:global(.tint .main #fz-msg){background:color-mix(in srgb,var(--bg) calc(var(--glassy)*100%),transparent)!important}
  :global(.tint .main :is([role=menu],[role=dialog],[role=listbox],.dmenu,.vmenu,.qpick,.gp,.ep,.pop)),
  :global(.tint .main .card[style*="position:absolute"]){--surface:color-mix(in srgb,var(--surface-o) 94%,transparent);--surface2:var(--surface2-o);background:var(--surface);backdrop-filter:blur(18px)}
  :global(.tint .card:hover){box-shadow:none}
  /* Effet verre (surtout joli avec un fond en dégradé ou une image). */
  :global(.glass header){background:color-mix(in srgb,var(--surface) 68%,transparent)!important;backdrop-filter:blur(16px) saturate(1.3)}
  :global(.glass .card){background:color-mix(in srgb,var(--surface) 76%,transparent);backdrop-filter:blur(12px)}
  /* Accessibilité */
  :global(.dys),:global(.dys *:not(code):not(kbd):not(textarea):not(.fz-face)){font-family:OpenDyslexic,Inter,sans-serif!important;letter-spacing:.02em;word-spacing:.1em}
  :global(.ul a){text-decoration:underline!important}
  :global(.calm .card:hover),:global(.calm .btn:hover),:global(.calm .tab:hover),:global(.calm .nb:hover),:global(.calm .chip:hover),:global(.calm .pill:hover){transform:none!important}
  :global(.calm .neon),:global(.calm .orbit),:global(.calm .halo),:global(.calm .spk),:global(.calm .blob),:global(.calm .bn){animation:none!important}
</style>
