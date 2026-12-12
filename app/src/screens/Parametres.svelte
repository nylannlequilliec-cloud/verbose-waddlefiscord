<script lang="ts">
  // Paramètres façon Discord, mais à l'horizontale : onglets de catégories en haut (défilent sur
  // téléphone), réglages en cartes côte à côte, et une recherche qui fouille toutes les catégories.
  import { app, touch, keyName, type SetTab } from '../lib/store.svelte'
  import { askPermission, notify } from '../lib/notify'
  import { desktop, windows, autostart } from '../lib/desktop'
  import { updater } from '../lib/update.svelte'
  import { voice, QUALITY, type Quality } from '../lib/voice.svelte'
  import { toWebp } from '../lib/profile'
  import MicSettings from '../components/MicSettings.svelte'
  import GradientEditor from '../components/GradientEditor.svelte'
  import SetRow from '../components/settings/SetRow.svelte'
  import KeyCap from '../components/settings/KeyCap.svelte'
  import AnimStudio from '../components/settings/AnimStudio.svelte'
  import Themes from '../components/settings/Themes.svelte'
  import Account from '../components/settings/Account.svelte'
  import Profil from './Profil.svelte'
  import type { Group, Row } from '../components/settings/types'

  const TABS: [SetTab, string][] = [
    ['profil', 'Mon profil'], ['apparence', 'Apparence'], ['anim', 'Animations'], ['chat', 'Discussion'], ['voix', 'Voix & vidéo'],
    ['notifs', 'Notifications'], ['keys', 'Raccourcis'], ['prive', 'Confidentialité'], ['a11y', 'Accessibilité'], ['avance', 'Avancé'], ['about', 'À propos'],
  ]
  const voiceSet = (k: 'noiseMode' | 'echo' | 'agc' | 'inVol') => (v: unknown) => app.setVoiceProc({ [k]: v })

  const GROUPS: Group[] = [
    { tab: 'profil', title: 'Mon profil', wide: true, rows: [{ t: 'block', b: 'profile', l: 'Éditeur de profil', kw: 'avatar photo bannière bio pronoms accent décoration effet code html css pseudo nom' }] },

    { tab: 'apparence', title: 'Thème', rows: [
      { t: 'block', b: 'themes', l: 'Thèmes prêts', kw: 'nuit oled forêt sakura braise clair couleurs sombre' },
      { t: 'block', b: 'accent', l: "Couleur d'accent", kw: 'accent couleur corail' },
    ] },
    { tab: 'apparence', title: 'Interface', rows: [
      { t: 'range', k: 'scale', l: "Échelle de l'interface", h: 'Agrandit ou réduit tout', min: 80, max: 130, step: 5, u: '%' },
      { t: 'range', k: 'radius', l: 'Arrondi des coins', h: 'Cartes, panneaux, bulles', min: 0, max: 28, step: 1, u: 'px' },
      { t: 'range', k: 'sat', l: 'Saturation', h: 'Couleurs plus vives ou plus douces', min: 0, max: 160, step: 5, u: '%' },
      { t: 'sw', k: 'glass', l: 'Effet verre', h: 'Barre et cartes translucides et floutées (plus gourmand)' },
      { t: 'seg', k: 'startScreen', l: 'Écran au démarrage', o: [['dis', 'Discussion'], ['con', 'Appels'], ['com', 'Communautés']] },
      { t: 'sw', k: 'navLabels', l: 'Noms à côté des icônes', h: 'Dans la barre du haut (sur ordinateur)' },
    ] },
    { tab: 'apparence', title: 'Messages', rows: [
      { t: 'range', k: 'fontSize', l: 'Taille du texte', h: 'Dans les discussions', min: 12, max: 20, step: 1, u: 'px' },
      { t: 'seg', k: 'density', l: 'Densité', o: [['cozy', 'Aérée'], ['compact', 'Compacte']] },
      { t: 'range', k: 'msgGap', l: 'Espace entre messages', min: 0, max: 16, step: 1, u: 'px' },
      { t: 'sw', k: 'bubbles', l: 'Bulles colorées', h: 'Sinon texte à plat, tout à gauche (façon Discord)' },
    ] },
    { tab: 'apparence', title: 'Fond et dégradés', wide: true, rows: [
      { t: 'seg', k: 'bgMode', l: "Fond de l'app", h: 'Couleur unie, dégradé ou ton image', o: [['plain', 'Uni'], ['gradient', 'Dégradé'], ['image', 'Image']] },
      { t: 'range', k: 'bgDim', l: 'Douceur du fond', h: 'Assombrit et adoucit le dégradé ou l\'image (comme Discord)', min: 0, max: 90, step: 2, u: '%', when: () => app.prefs.bgMode !== 'plain' },
      { t: 'range', k: 'panelAlpha', l: 'Opacité des panneaux', h: 'Plus bas = on voit plus le fond à travers', min: 20, max: 95, step: 5, u: '%', when: () => app.prefs.bgMode !== 'plain' },
      { t: 'sw', k: 'accentGrad', l: 'Accent en dégradé', h: 'Boutons et onglets actifs' },
      { t: 'sw', k: 'navGrad', l: 'Barre du haut en dégradé', h: 'La navbar prend le dégradé' },
      { t: 'block', b: 'grad', l: 'Éditeur de dégradé', kw: 'dégradé gradient arrêts angle linéaire radial conique fond accent navbar' },
      { t: 'block', b: 'bgimg', l: 'Image de fond', kw: 'image fond wallpaper photo' },
    ] },
    { tab: 'apparence', title: 'Thème codable', rows: [{ t: 'block', b: 'code', l: 'Thème en code', kw: 'variables css code thème' }] },

    { tab: 'anim', title: "Studio d'animations", wide: true, rows: [
      { t: 'sw', k: 'anim', l: 'Animations', h: "Toutes les animations de l'app" },
      { t: 'block', b: 'studio', l: 'Courbe et vitesse', kw: 'bezier courbe vitesse durée ressort rebond' },
    ] },
    { tab: 'anim', title: 'Effets', rows: [
      { t: 'sw', k: 'profileFx', l: 'Effets de profil des autres', h: 'Neige, confettis… sur les cartes de profil' },
      { t: 'sw', k: 'reduceMotion', l: 'Réduire les mouvements', h: 'Garde les fondus, coupe les boucles et les sauts' },
      { t: 'sw', k: 'dockTab', l: "Languette du dock d'appel", h: "Pour ouvrir le dock d'appel en haut" },
    ] },

    { tab: 'chat', title: 'Affichage', rows: [
      { t: 'sw', k: 'avatars', l: 'Afficher les avatars', h: 'À côté des messages' },
      { t: 'sw', k: 'group', l: 'Regrouper les messages', h: 'Les messages qui se suivent sous un seul nom' },
      { t: 'sw', k: 'h24', l: 'Heure sur 24 h', h: '21:04 au lieu de 9:04 PM' },
      { t: 'sw', k: 'typing', l: 'Voir qui écrit', h: '« Léa écrit… »' },
      { t: 'sw', k: 'bigEmoji', l: 'Gros emojis', h: 'Un message fait que d\'emojis s\'affiche en grand' },
    ] },
    { tab: 'chat', title: 'Liens et médias', rows: [
      { t: 'sw', k: 'embeds', l: 'Aperçu des liens', h: 'Titre et image des sites partagés' },
      { t: 'sw', k: 'gifAutoplay', l: 'Lire les GIF tout seuls', h: 'Sinon au survol / au toucher' },
      { t: 'seg', k: 'spoilers', l: 'Spoilers', h: '||texte caché||', o: [['click', 'Au clic'], ['show', 'Toujours visibles']] },
    ] },
    { tab: 'chat', title: 'Écriture', rows: [
      { t: 'sw', k: 'enter', l: 'Envoyer avec Entrée', h: 'Maj + Entrée pour un retour à la ligne', when: () => !touch },
      { t: 'sw', k: 'sendTyping', l: 'Montrer quand j\'écris', h: 'Les autres voient « … écrit »' },
    ] },

    { tab: 'voix', title: 'Micro et sortie', wide: true, rows: [{ t: 'block', b: 'mic', l: 'Appareils et test du micro', kw: 'micro casque sortie test sensibilité seuil vumètre' }] },
    { tab: 'voix', title: 'Traitement de la voix', rows: [
      { t: 'seg', k: 'noiseMode', l: 'Réduction de bruit', h: 'Forte = RNNoise (clavier, ventilo, aspirateur)', o: [['rnnoise', 'Forte (RNNoise)'], ['browser', 'Navigateur'], ['off', 'Désactivée']], set: voiceSet('noiseMode') },
      { t: 'block', b: 'noiseinfo', l: 'État de la réduction de bruit', kw: 'rnnoise' },
      { t: 'sw', k: 'echo', l: "Annulation d'écho", h: 'Utile sans casque', set: voiceSet('echo') },
      { t: 'sw', k: 'agc', l: 'Gain automatique', h: 'Ajuste le volume de ta voix tout seul', set: voiceSet('agc') },
      { t: 'range', k: 'inVol', l: 'Volume du micro', h: 'Ce que les autres entendent', min: 0, max: 200, step: 5, u: '%', set: voiceSet('inVol') },
      { t: 'range', k: 'outVol', l: 'Volume des autres', h: 'Ce que tu entends', min: 0, max: 100, step: 5, u: '%', set: (v) => app.setOutVol(v) },
    ] },
    { tab: 'voix', title: 'Mode du micro', rows: [{ t: 'block', b: 'ptt', l: 'Détection vocale ou appuyer pour parler', kw: 'ptt touche push to talk' }] },
    { tab: 'voix', title: 'Sons et partage', rows: [
      { t: 'sw', k: 'callSounds', l: "Sons d'arrivée et de départ", h: "Quand quelqu'un rejoint ou quitte l'appel" },
      { t: 'seg', k: 'shareQ', l: "Qualité du partage d'écran", o: (Object.keys(QUALITY) as Quality[]).map((q) => [q, QUALITY[q].name]) },
      { t: 'sw', k: 'sharePreview', l: 'Aperçu de mon écran partagé', h: 'Une image fixe rafraîchie toutes les 3 s (pas d\'effet miroir)' },
      ...(windows ? [{ t: 'sw', k: 'hideShareBar', l: 'Cacher la barre « partage votre écran » de Windows', h: 'Fiscord montre déjà que tu partages, avec un bouton Arrêter' } as Row] : []),
    ] },

    { tab: 'notifs', title: 'Notifications', rows: [
      { t: 'sw', k: 'notifs', l: 'Notifications', h: "Sur l'ordinateur et le téléphone", set: (v) => { app.prefs.notifs = v; if (v) askPermission() } },
      { t: 'sw', k: 'notifPreview', l: 'Montrer le message', h: 'Sinon juste « Nouveau message »' },
      { t: 'block', b: 'notiftest', l: 'Tester une notification', kw: 'test' },
    ] },
    { tab: 'notifs', title: 'Sons', rows: [
      { t: 'sw', k: 'sounds', l: 'Sons', h: 'Petit son à chaque message' },
      { t: 'sw', k: 'ringSound', l: 'Sonnerie des appels', h: "Quand quelqu'un t'appelle" },
    ] },
    { tab: 'notifs', title: 'Serveurs et badge', rows: [
      { t: 'sw', k: 'guildAll', l: 'Seulement quand on me mentionne', h: 'Dans les serveurs (@monpseudo)', inv: true },
      { t: 'sw', k: 'titleBadge', l: 'Non-lus dans le titre', h: '« (3) Fiscord » et pastille sur l\'icône' },
    ] },
    { tab: 'notifs', title: 'Ne pas déranger programmé', rows: [
      { t: 'sw', k: 'dndSched', l: 'Silence tous les jours', h: 'Ni son ni notification sur cette plage' },
      { t: 'block', b: 'dndtimes', l: 'Plage horaire', kw: 'nuit heure silence' },
    ] },

    { tab: 'keys', title: 'Appels', rows: [
      { t: 'block', b: 'pttkey', l: 'Touche pour parler', kw: 'ptt push to talk' },
      { t: 'block', b: 'mutekey', l: 'Couper / rallumer le micro', kw: 'muet raccourci' },
      { t: 'block', b: 'deafkey', l: 'Couper / remettre le son', kw: 'casque sourdine raccourci' },
    ] },
    { tab: 'keys', title: 'Navigation', rows: [
      { t: 'sw', k: 'searchKey', l: 'Ctrl + K : recherche rapide', h: 'Trouver une personne ou une discussion' },
      { t: 'block', b: 'keylist', l: 'Autres raccourcis', kw: 'échap entrée flèche' },
    ] },

    { tab: 'prive', title: 'Demandes et activité', rows: [
      { t: 'seg', k: 'friendReq', l: "Qui peut m'ajouter en ami", h: 'Gardé sur cet appareil pour l\'instant (le serveur ne le gère pas encore)', o: [['all', 'Tout le monde'], ['friends', "Amis d'amis"], ['none', 'Personne']] },
      { t: 'sw', k: 'showActivity', l: 'Montrer mon activité', h: '« En appel » sur ma carte de profil' },
      { t: 'sw', k: 'sendTyping', l: 'Montrer quand j\'écris', h: 'Les autres voient « … écrit »' },
    ] },
    { tab: 'prive', title: 'Compte et sécurité', rows: [{ t: 'block', b: 'account', l: 'Mot de passe et déconnexion', kw: 'mot de passe sécurité déconnexion appareils admin oublié invitation' }] },

    { tab: 'a11y', title: 'Lisibilité', rows: [
      { t: 'sw', k: 'highContrast', l: 'Contraste élevé', h: 'Bordures et textes secondaires plus marqués' },
      { t: 'sw', k: 'dyslexia', l: 'Police pour la dyslexie', h: 'OpenDyslexic, lettres plus espacées' },
      { t: 'sw', k: 'underline', l: 'Souligner les liens' },
      { t: 'range', k: 'fontSize', l: 'Taille du texte des messages', min: 12, max: 20, step: 1, u: 'px' },
    ] },
    { tab: 'a11y', title: 'Mouvement', rows: [
      { t: 'sw', k: 'reduceMotion', l: 'Réduire les mouvements', h: 'Garde les fondus, coupe les boucles et les sauts' },
      { t: 'sw', k: 'anim', l: 'Animations', h: 'Tout couper' },
    ] },
    { tab: 'a11y', title: 'Clavier et tactile', rows: [
      { t: 'sw', k: 'focusRing', l: 'Contour de focus', h: 'Navigation au clavier' },
      { t: 'sw', k: 'bigTargets', l: 'Grandes cibles', h: 'Boutons plus gros au tactile' },
    ] },

    ...(desktop ? [{ tab: 'avance', title: 'Ordinateur', rows: [
      { t: 'sw', k: 'closeTray', l: 'Fermer = réduire dans la barre des tâches', h: 'Le × garde Fiscord ouvert près de l\'heure. Clic droit sur l\'icône > Quitter pour fermer vraiment.' },
      { t: 'block', b: 'autostart', l: 'Lancer au démarrage', kw: 'démarrage windows' },
    ] } as Group] : []),
    { tab: 'avance', title: 'Mes réglages', rows: [{ t: 'block', b: 'data', l: 'Exporter, importer, remettre à zéro', kw: 'export import json sauvegarde réinitialiser reset' }] },
    { tab: 'avance', title: 'Cache', rows: [{ t: 'block', b: 'cache', l: 'Vider le cache', kw: 'cache mémoire recharger' }] },
    { tab: 'avance', title: 'Développeur', rows: [
      { t: 'sw', k: 'devMode', l: 'Mode développeur', h: 'Identifiants copiables sur les profils' },
      { t: 'block', b: 'devinfo', l: 'Infos techniques', kw: 'serveur version debug livekit' },
    ] },

    { tab: 'about', title: 'Fiscord', wide: true, rows: [{ t: 'block', b: 'about', l: 'Version et mises à jour', kw: 'version mise à jour update' }] },
  ]

  let q = $state('')
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  const visible = (r: Row) => !r.when || r.when()
  const shown = $derived.by(() => {
    const ql = norm(q.trim())
    if (!ql) return GROUPS.filter((g) => g.tab === app.setTab).map((g) => ({ ...g, rows: g.rows.filter(visible) }))
    return GROUPS.map((g) => ({ ...g, rows: g.rows.filter((r) => visible(r) && norm(`${r.l} ${r.h ?? ''} ${r.kw ?? ''} ${g.title}`).includes(ql)) })).filter((g) => g.rows.length)
  })
  const tabName = (t: SetTab) => TABS.find((x) => x[0] === t)?.[1] ?? ''

  // Indicateur d'onglet qui glisse (transform seulement).
  let strip = $state<HTMLDivElement>()
  let ind = $state({ x: 0, w: 0 })
  $effect(() => {
    void app.setTab; void q
    const b = strip?.querySelector<HTMLElement>('.stab.on')
    if (b) { ind = { x: b.offsetLeft, w: b.offsetWidth }; b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: app.prefs.anim ? 'smooth' : 'auto' }) }
  })

  // --- blocs
  let gTarget = $state<'bg' | 'accent' | 'nav'>('bg')
  async function bgPick(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0]
    if (!f) return
    try {
      const blob = await toWebp(f, 1600, 0)
      app.bgImg = await new Promise<string>((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result as string); fr.readAsDataURL(blob) })
      app.prefs.bgMode = 'image'
    } catch { app.toast('Image illisible') }
  }
  const globalOk = $derived(/^(Key[A-Z]|Digit\d|F\d{1,2}|Numpad\w+|NumLock|Backquote|Backslash|Bracket(Left|Right)|Comma|Equal|Minus|Period|Quote|Semicolon|Slash|Space|Tab|CapsLock|Insert|Delete|Home|End|Page(Up|Down)|Pause|ScrollLock|PrintScreen|Arrow\w+)$/.test(app.prefs.pttKey))
  let auto = $state<boolean | null>(null)
  if (desktop) autostart().then((v) => (auto = v))
  async function toggleAuto() {
    const got = await autostart(!auto)
    if (got === null) app.toast('Impossible de changer le lancement au démarrage')
    else auto = got
  }
  let checking = $state(false)
  async function checkNow() { checking = true; await updater.check(); checking = false; app.toast(updater.next ? `Version ${updater.next} disponible` : 'Tu as la dernière version') }
  let confirmReset = $state(false)
  function exportJson() {
    const url = URL.createObjectURL(new Blob([app.exportSettings()], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url; a.download = 'fiscord-reglages.json'; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function importJson(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0]
    ;(e.currentTarget as HTMLInputElement).value = ''
    if (!f) return
    try { app.importSettings(await f.text()); app.toast('Réglages importés') } catch (x) { app.toast('Import impossible : ' + (x as Error).message) }
  }
  const NOISE_NOW = { rnnoise: 'RNNoise actif sur ton micro', browser: 'Réduction du navigateur active', off: 'Aucune réduction', '': '' } as const
</script>

<section class="scr sets">
  <div class="shead">
    <h1>Paramètres</h1>
    <label class="srch"><span class="sr">Chercher un réglage</span>
      <input class="field" type="search" bind:value={q} placeholder="Chercher un réglage…" autocomplete="off">
    </label>
  </div>
  <div class="strip" bind:this={strip} role="tablist" aria-label="Catégories">
    <span class="ind" class:hid={!!q.trim()} style="transform:translateX({ind.x}px);width:{ind.w}px" aria-hidden="true"></span>
    {#each TABS as [id, label] (id)}
      <button class="stab" class:on={!q.trim() && app.setTab === id} role="tab" aria-selected={!q.trim() && app.setTab === id} onclick={() => { q = ''; app.setTab = id }}>{label}</button>
    {/each}
  </div>

  {#key q.trim() ? 'q' : app.setTab}
    <div class="g-set grid scr">
      {#each shown as g, gi (g.tab + g.title)}
        <div class="card flat it sgrp" class:wide={g.wide} style="animation-delay:{Math.min(gi, 8) * 55}ms">
          <h2>{g.title}{#if q.trim()}<button class="chipt" onclick={() => { q = ''; app.setTab = g.tab }}>{tabName(g.tab)}</button>{/if}</h2>
          {#each g.rows as r (r.t === 'block' ? r.b : String(r.k) + r.l)}
            {#if r.t !== 'block'}<SetRow row={r} />
            {:else if r.b === 'profile'}<Profil />
            {:else if r.b === 'themes'}<Themes part="themes" />
            {:else if r.b === 'accent'}<div class="blk"><b>Couleur d'accent</b><Themes part="accent" /></div>
            {:else if r.b === 'code'}<Themes part="code" />
            {:else if r.b === 'grad'}
              <div class="blk">
                <span class="segs">{#each [['bg', "Fond de l'app"], ['accent', 'Accent'], ['nav', 'Barre du haut']] as [k, l] (k)}<button class="seg" class:on={gTarget === k} onclick={() => (gTarget = k as typeof gTarget)}>{l}</button>{/each}</span>
                {#if gTarget === 'bg'}<GradientEditor bind:value={app.look.bgGrad} label="Fond de l'app" />
                {:else if gTarget === 'accent'}<GradientEditor bind:value={app.look.accentG} label="Accent" />
                {:else}<GradientEditor bind:value={app.look.navG} label="Barre du haut" />{/if}
                <small>{gTarget === 'bg' ? (app.prefs.bgMode === 'gradient' ? 'Appliqué au fond.' : 'Choisis « Dégradé » dans Fond de l\'app pour l\'appliquer.') : gTarget === 'accent' ? (app.prefs.accentGrad ? 'Appliqué aux boutons et onglets actifs.' : 'Active « Accent en dégradé » pour l\'appliquer.') : app.prefs.navGrad ? 'Appliqué à la barre du haut.' : 'Active « Barre du haut en dégradé » pour l\'appliquer.'} Le dégradé de ta bannière se règle dans Mon profil.</small>
              </div>
            {:else if r.b === 'bgimg'}
              <div class="srow"><span class="lab"><b>Image de fond</b><small>Gardée sur cet appareil, assombrie pour rester lisible</small></span>
                <span class="acts">{#if app.bgImg}<span class="thumb" style="background-image:url({app.bgImg})"></span><button class="btn ghost" onclick={() => { app.bgImg = ''; if (app.prefs.bgMode === 'image') app.prefs.bgMode = 'plain' }}>Retirer</button>{/if}
                  <label class="btn pr file">Choisir…<input type="file" accept="image/*" hidden onchange={bgPick}></label></span></div>
            {:else if r.b === 'studio'}<AnimStudio />
            {:else if r.b === 'mic'}<MicSettings />
            {:else if r.b === 'noiseinfo'}
              <div class="srow"><span class="lab"><small>{voice.procError || (app.inCall && voice.noiseActive ? NOISE_NOW[voice.noiseActive] : app.prefs.noiseMode === 'rnnoise' ? 'Réseau de neurones qui ne garde que la voix. Remplace la réduction du navigateur. S\'applique tout de suite, même en appel.' : 'S\'applique tout de suite, même en appel.')}</small></span></div>
            {:else if r.b === 'ptt' || r.b === 'pttkey'}
              {#if r.b === 'ptt'}
                <div class="srow"><span class="lab"><b>Mode du micro</b><small>{app.prefs.ptt ? 'On ne t\'entend que quand tu tiens la touche.' : 'Ta voix part dès que tu parles.'}</small></span>
                  <span class="segs"><button class="seg" class:on={!app.prefs.ptt} onclick={() => (app.prefs.ptt = false)}>Détection vocale</button><button class="seg" class:on={app.prefs.ptt} onclick={() => (app.prefs.ptt = true)}>Appuyer pour parler</button></span></div>
              {/if}
              {#if app.prefs.ptt || r.b === 'pttkey'}
                <div class="srow"><span class="lab"><b>Touche pour parler</b><small>{!app.prefs.ptt ? 'Active « Appuyer pour parler » dans Voix & vidéo.' : !globalOk ? 'Cette touche ne marche que quand Fiscord est au premier plan.' : desktop ? 'Marche aussi en jeu (réservée à Fiscord pendant un appel).' : 'Marche quand Fiscord est au premier plan.'}</small></span>
                  <KeyCap value={app.prefs.pttKey} label="Touche pour parler" onpick={(c, n) => { app.prefs.pttKey = c; app.prefs.pttName = n }} /></div>
              {/if}
            {:else if r.b === 'mutekey' || r.b === 'deafkey'}
              {@const k = r.b === 'mutekey' ? 'muteKey' : 'deafKey'}
              <div class="srow"><span class="lab"><b>{r.l}</b><small>Pendant un appel, quand Fiscord est au premier plan</small></span>
                <span class="acts"><KeyCap combo value={app.prefs[k]} label={r.l} onpick={(c) => (app.prefs[k] = c)} />{#if app.prefs[k]}<button class="btn ghost" onclick={() => (app.prefs[k] = '')} aria-label="Retirer le raccourci">✕</button>{/if}</span></div>
            {:else if r.b === 'keylist'}
              <ul class="kl">
                <li><kbd>Échap</kbd> ferme une fenêtre, la recherche ou une carte de profil</li>
                <li><kbd>Entrée</kbd> envoie · <kbd>Maj</kbd>+<kbd>Entrée</kbd> retour à la ligne</li>
                <li><kbd>↑</kbd> dans un champ vide : modifier ton dernier message</li>
                <li><kbd>Entrée</kbd> dans la recherche : ouvre le premier résultat</li>
              </ul>
            {:else if r.b === 'notiftest'}
              <div class="srow"><span class="lab"><b>Tester</b><small>{app.quiet ? 'Silence en cours (Ne pas déranger)' : 'Envoie une notification d\'essai'}</small></span>
                <button class="btn ghost" onclick={() => { askPermission(); notify('Fiscord', app.prefs.notifPreview ? 'Ceci est une notification d\'essai 👋' : 'Nouveau message') }}>Tester</button></div>
            {:else if r.b === 'dndtimes'}
              <div class="srow"><span class="lab"><b>De … à …</b><small>{app.prefs.dndSched ? (app.quiet ? 'Silence en ce moment' : 'Pas maintenant') : 'Désactivé'}</small></span>
                <span class="acts"><input class="field tm" type="time" bind:value={app.prefs.dndFrom} aria-label="Début du silence"> → <input class="field tm" type="time" bind:value={app.prefs.dndTo} aria-label="Fin du silence"></span></div>
            {:else if r.b === 'account'}<Account />
            {:else if r.b === 'autostart'}
              {#if auto !== null}<div class="srow"><span class="lab"><b>Lancer au démarrage {windows ? 'de Windows' : "de l'ordinateur"}</b><small>Fiscord s'ouvre réduit, prêt à recevoir messages et appels</small></span>
                <button class="sw" class:on={auto} role="switch" aria-checked={auto} aria-label="Lancer au démarrage" onclick={toggleAuto}></button></div>{/if}
              {#if !app.trayOk}<small>Barre des tâches indisponible ici.</small>{/if}
            {:else if r.b === 'data'}
              <div class="acts wrap">
                <button class="btn ghost" onclick={exportJson}>Exporter (.json)</button>
                <label class="btn ghost file">Importer…<input type="file" accept="application/json,.json" hidden onchange={importJson}></label>
                {#if confirmReset}<button class="btn danger" onclick={() => { app.resetSettings(); confirmReset = false; app.toast('Réglages remis à zéro') }}>Oui, tout remettre</button><button class="btn ghost" onclick={() => (confirmReset = false)}>Annuler</button>
                {:else}<button class="btn ghost" style="color:var(--danger)" onclick={() => (confirmReset = true)}>Remettre à zéro</button>{/if}
              </div>
              <small>Thème, animations, sons, raccourcis… (pas ton compte ni tes messages).</small>
            {:else if r.b === 'cache'}
              <div class="srow"><span class="lab"><b>Vider le cache</b><small>Oublie les messages et profils gardés en mémoire, puis recharge depuis le serveur</small></span>
                <button class="btn ghost" onclick={() => { app.clearCache(); app.toast('Cache vidé') }}>Vider</button></div>
            {:else if r.b === 'devinfo'}
              <dl class="dev">
                <dt>Serveur</dt><dd>{app.server}</dd>
                <dt>Mon id</dt><dd>{app.me?.id}</dd>
                <dt>Version</dt><dd>{updater.version || 'web (dev)'}</dd>
                <dt>Temps réel</dt><dd>{app.link === 'on' ? 'connecté' : 'coupé'}</dd>
                <dt>Moteur d'appel</dt><dd>{voice.loaded ? 'chargé' : 'pas encore chargé'}{voice.noiseActive ? ' · bruit : ' + voice.noiseActive : ''}</dd>
                <dt>Profils serveur</dt><dd>{app.profilesOff ? 'pas encore sur ce serveur' : 'oui'}</dd>
                <dt>Écran</dt><dd>{innerWidth}×{innerHeight} · {touch ? 'tactile' : 'souris'}</dd>
                <dt>Navigateur</dt><dd class="ua">{navigator.userAgent}</dd>
              </dl>
            {:else if r.b === 'about'}
              <div class="about">
                <div class="logo" aria-hidden="true">F</div>
                <div class="lab"><b>Fiscord {updater.version}</b><small>L'appli de discussion et d'appels entre potes. Tes messages restent sur ton serveur.</small>
                  {#if updater.error}<small role="alert" style="color:var(--danger)">{updater.error}</small>{/if}</div>
                {#if updater.next}<button class="btn" onclick={() => updater.install()} style="background:#23854f;color:#fff">Installer la version {updater.next}</button>
                {:else if updater.version}<button class="btn ghost" onclick={checkNow} disabled={checking}>{checking ? 'Recherche…' : 'Vérifier les mises à jour'}</button>
                {:else}<small>Mises à jour automatiques dans l'appli installée.</small>{/if}
              </div>
            {/if}
          {/each}
        </div>
      {:else}
        <p class="none">Aucun réglage ne correspond à « {q} ».</p>
      {/each}
    </div>
  {/key}
</section>

<style>
  .sets{display:flex;flex-direction:column;gap:14px}
  .shead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  h1{margin:0;font:700 26px 'Space Grotesk',sans-serif}
  .srch{flex:0 1 340px;min-width:200px}
  .srch input{width:100%}
  .strip{position:relative;display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;padding:4px;background:var(--surface);border:1px solid var(--border);border-radius:16px;scroll-snap-type:x proximity}
  .strip::-webkit-scrollbar{display:none}
  .ind{position:absolute;left:0;top:4px;bottom:4px;border-radius:12px;background:var(--accent-bg,var(--accent));transition:transform calc(.45s*var(--spd)) var(--ease),width calc(.45s*var(--spd)) var(--ease),opacity .2s;z-index:0}
  .ind.hid{opacity:0}
  .stab{position:relative;z-index:1;flex-shrink:0;height:40px;padding:0 14px;border:0;border-radius:12px;background:transparent;color:var(--muted);font:600 14px Inter,sans-serif;cursor:pointer;white-space:nowrap;scroll-snap-align:center;transition:color .25s,transform calc(.2s*var(--spd)) var(--ease)}
  .stab:hover{color:var(--text);transform:translateY(-1px)}
  .stab.on{color:var(--on-accent)}
  .grid{align-items:start}
  .sgrp{padding:14px 18px 10px;min-width:0}
  .sgrp.wide{grid-column:1/-1}
  h2{margin:0 0 6px;font-size:16px;display:flex;align-items:center;gap:8px}
  .chipt{margin-left:auto;height:24px;padding:0 10px;border-radius:999px;border:1px solid var(--border);background:var(--surface2);color:var(--muted);font:600 11px Inter,sans-serif;cursor:pointer}
  .none{color:var(--muted);font-size:14px}
  :global(.srow){display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;border-top:1px solid var(--border);padding:6px 0;flex-wrap:wrap}
  :global(.srow .lab),.about .lab{display:flex;flex-direction:column;min-width:0;flex:1 1 180px}
  :global(.srow .lab b){font-size:14px}
  :global(.srow .lab small){font-size:12px;color:var(--muted)}
  :global(.segs){display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px;flex-shrink:0;flex-wrap:wrap}
  :global(.srow .rg){display:flex;align-items:center;gap:8px;flex-shrink:0}
  :global(.srow .rg input){width:140px}
  :global(.srow .val){font:12px 'JetBrains Mono',monospace;min-width:48px;text-align:right}
  .blk{display:flex;flex-direction:column;gap:10px;border-top:1px solid var(--border);padding:10px 0}
  .blk b{font-size:14px}
  small{font-size:12px;color:var(--muted)}
  .acts{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .acts.wrap{padding:6px 0}
  .btn.pr{background:var(--accent);color:var(--on-accent)}
  .btn.ghost{background:var(--surface2);color:var(--text)}
  .btn.danger{background:var(--danger);color:#fff}
  .file{display:inline-flex;align-items:center;cursor:pointer}
  .thumb{width:64px;height:40px;border-radius:8px;background:center/cover;border:1px solid var(--border)}
  .tm{height:40px;width:120px}
  .kl{margin:6px 0;padding-left:18px;font-size:13px;line-height:2;color:var(--muted)}
  kbd{font:600 12px 'JetBrains Mono',monospace;padding:2px 6px;border-radius:6px;background:var(--surface2);border:1px solid var(--border);color:var(--text)}
  .dev{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:6px 0;font-size:12px}
  .dev dt{color:var(--muted)}
  .dev dd{margin:0;font-family:'JetBrains Mono',monospace;overflow-wrap:anywhere}
  .dev .ua{font-size:11px}
  .about{display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:6px 0}
  .logo{width:56px;height:56px;border-radius:16px;display:grid;place-items:center;font:700 28px 'Space Grotesk',sans-serif;background:var(--accent-bg,var(--accent));color:var(--on-accent);animation:wob 3s var(--ease) infinite}
  @keyframes wob{0%,100%{transform:rotate(0)}50%{transform:rotate(-6deg) scale(1.05)}}
</style>
