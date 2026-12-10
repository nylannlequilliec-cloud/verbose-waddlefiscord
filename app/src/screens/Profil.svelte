<script lang="ts">
  import { app } from '../lib/store.svelte'
  import { THEMES, BANNERS, toCode, parseThemeCode, contrast } from '../lib/theme'
  import { ini } from '../lib/util'

  let dname = $state(app.me?.display_name ?? '')
  let nameMsg = $state('')
  let codeMsg = $state('')
  let codeOk = $state(true)
  const SPARKS = [6, 18, 27, 39, 48, 57, 66, 74, 85, 93].map((x, i) => ({ x, d: (i * 0.37) % 3.2 }))
  const DECOS = [['none', 'Aucune'], ['neon', 'Anneau néon'], ['halo', 'Halo'], ['orbit', 'Orbite']]
  const EFFECTS = [['none', 'Aucun'], ['spark', 'Étincelles'], ['aurora', 'Aurore']]

  async function saveName(e: Event) {
    e.preventDefault()
    try { await app.rename(dname); nameMsg = 'Pseudo enregistré' } catch (x) { nameMsg = (x as Error).message }
  }
  let curPw = $state('')
  let newPw = $state('')
  let newPw2 = $state('')
  let pwMsg = $state('')
  let pwOk = $state(false)
  let pwBusy = $state(false)
  let confirmAll = $state(false)

  async function savePw(e: Event) {
    e.preventDefault()
    pwOk = false
    if (newPw.length < 8) { pwMsg = 'Le nouveau mot de passe doit faire au moins 8 caractères'; return }
    if (newPw !== newPw2) { pwMsg = 'Les deux mots de passe ne correspondent pas'; return }
    pwBusy = true
    try {
      await app.changePassword(curPw, newPw)
      pwOk = true; pwMsg = 'Mot de passe changé. Tes autres appareils ont été déconnectés.'
      curPw = newPw = newPw2 = ''
    } catch (x) { pwMsg = (x as Error).message } finally { pwBusy = false }
  }

  function applyCode() {
    const { theme, ignored } = parseThemeCode(app.look.code, app.look.theme)
    const c1 = contrast(theme.text, theme.bg), c2 = contrast(theme.text, theme.surface)
    if ((c1 !== null && c1 < 3) || (c2 !== null && c2 < 3)) {
      codeOk = false
      codeMsg = 'Refusé : le texte serait illisible (contraste trop faible entre text et bg/surface)'
      return
    }
    app.look.theme = theme
    app.look.themeName = 'Perso'
    codeOk = !ignored.length
    codeMsg = ignored.length ? 'Ignoré : ' + ignored.join(', ') : 'Thème appliqué'
  }
  function resetCode() {
    app.look.theme = THEMES.Nuit; app.look.themeName = 'Nuit'; app.look.code = toCode(THEMES.Nuit)
    codeOk = true; codeMsg = 'Thème remis à zéro'
  }
</script>

<section class="scr" style="display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start">
  <div style="flex:1 1 340px;max-width:420px;display:flex;flex-direction:column;gap:12px">
    <div class="card flat" style="position:relative;overflow:hidden;padding-bottom:18px">
      {#if app.look.effect === 'spark'}<div aria-hidden="true" style="position:absolute;inset:0;pointer-events:none">{#each SPARKS as k (k.x)}<span class="spk" style="left:{k.x}%;animation-delay:{k.d}s"></span>{/each}</div>{/if}
      {#if app.look.effect === 'aurora'}<div aria-hidden="true" style="position:absolute;inset:0;pointer-events:none"><span class="blob" style="left:-40px;top:120px;background:var(--accent)"></span><span class="blob" style="right:-60px;top:200px;background:#38e1ff;animation-delay:-3s"></span></div>{/if}
      <div style="height:120px;background:{BANNERS[app.look.banner][1]};transition:background .5s"></div>
      <div style="position:relative;padding:0 18px;margin-top:-44px;display:flex;align-items:flex-end;gap:12px">
        <span class:halo={app.look.deco === 'halo'} style="position:relative;width:88px;height:88px;border-radius:50%">
          {#if app.look.deco === 'neon'}<span class="neon"></span>{/if}
          {#if app.look.deco === 'orbit'}<span class="orbit"></span>{/if}
          <span style="position:relative;width:88px;height:88px;border-radius:50%;display:grid;place-items:center;font:700 32px 'Space Grotesk',sans-serif;background:#c9cddb;color:#0d0e12;border:5px solid var(--surface)">{ini(dname || 'Toi')}</span>
        </span>
      </div>
      <div style="position:relative;padding:10px 18px 0;display:flex;flex-direction:column;gap:4px">
        <h1 style="margin:0;font:700 24px 'Space Grotesk',sans-serif">{dname}</h1>
        <p style="margin:0;font-size:13px;color:var(--muted)">@{app.me?.username}</p>
        <p style="margin:8px 0 0;font-size:14px;line-height:1.5;white-space:pre-line">{app.look.bio}</p>
      </div>
    </div>
    <form onsubmit={saveName} style="display:flex;flex-direction:column;gap:8px">
      <label for="fz-name" style="font-size:13px;font-weight:600;color:var(--muted)">Pseudo affiché (visible par tes potes)</label>
      <span style="display:flex;gap:8px">
        <input id="fz-name" bind:value={dname} maxlength="32" style="flex:1;height:44px;border-radius:12px;border:1px solid var(--field);background:var(--surface);color:var(--text);padding:0 14px;font:14px Inter,sans-serif">
        <button class="btn" type="submit" style="background:var(--accent);color:var(--on-accent)">Enregistrer</button>
      </span>
      {#if nameMsg}<span class="msg" style="font-size:13px;color:var(--muted)">{nameMsg}</span>{/if}
    </form>
    <label for="fz-bio" style="font-size:13px;font-weight:600;color:var(--muted)">Bio (sur cet appareil pour l'instant)</label>
    <textarea id="fz-bio" bind:value={app.look.bio} maxlength="160" rows="3" placeholder="Quelques mots sur toi" style="border-radius:12px;border:1px solid var(--field);background:var(--surface);color:var(--text);padding:10px 14px;font:14px Inter,sans-serif;resize:vertical"></textarea>
    <form class="card flat" onsubmit={savePw} style="padding:14px;display:flex;flex-direction:column;gap:8px">
      <h2 style="margin:0 0 4px;font-size:15px">Sécurité</h2>
      <input class="field" type="password" autocomplete="current-password" placeholder="Mot de passe actuel" aria-label="Mot de passe actuel" bind:value={curPw} required>
      <input class="field" type="password" autocomplete="new-password" placeholder="Nouveau mot de passe (8 caractères min.)" aria-label="Nouveau mot de passe" bind:value={newPw} required minlength="8">
      <input class="field" type="password" autocomplete="new-password" placeholder="Confirmer le nouveau mot de passe" aria-label="Confirmer le nouveau mot de passe" bind:value={newPw2} required>
      <button class="btn" type="submit" disabled={pwBusy} style="align-self:flex-start;background:var(--accent);color:var(--on-accent)">{pwBusy ? 'Un instant…' : 'Changer le mot de passe'}</button>
      {#if pwMsg}<span role="status" style="font-size:13px;color:{pwOk ? 'var(--ok)' : 'var(--danger)'}">{pwMsg}</span>{/if}
      <div style="display:flex;gap:8px;flex-wrap:wrap;border-top:1px solid var(--border);padding-top:10px;margin-top:4px">
        <button class="btn" type="button" onclick={() => app.logout()} style="background:var(--surface2);color:var(--text)">Se déconnecter</button>
        {#if confirmAll}
          <button class="btn" type="button" onclick={() => app.logout(true)} style="background:var(--danger);color:#fff">Oui, tout déconnecter</button>
          <button class="btn" type="button" onclick={() => (confirmAll = false)} style="background:var(--surface2);color:var(--text)">Annuler</button>
        {:else}
          <button class="btn" type="button" onclick={() => (confirmAll = true)} style="background:var(--surface2);color:var(--danger)">Déconnecter tous mes appareils</button>
        {/if}
      </div>
    </form>
  </div>
  <div style="flex:999 1 420px;min-width:0;display:flex;flex-direction:column;gap:18px">
    <div><p style="margin:0 0 12px;font-size:12px;color:var(--muted)">Bannière, décoration, effet et thème sont visibles seulement par toi pour l'instant.</p><h2 style="margin:0 0 10px;font-size:15px">Bannière</h2><div style="display:flex;gap:10px;flex-wrap:wrap">
      {#each BANNERS as [name, css], i (name)}<button class="card" class:sel={app.look.banner === i} onclick={() => (app.look.banner = i)} aria-label="Bannière {name}" style="width:96px;height:52px;cursor:pointer;background:{css};padding:0"></button>{/each}
    </div></div>
    <div><h2 style="margin:0 0 10px;font-size:15px">Décoration d'avatar</h2><div style="display:flex;gap:8px;flex-wrap:wrap">
      {#each DECOS as [v, label] (v)}<button class="pill" class:on={app.look.deco === v} onclick={() => (app.look.deco = v)}>{label}</button>{/each}
    </div></div>
    <div><h2 style="margin:0 0 10px;font-size:15px">Effet de profil</h2><div style="display:flex;gap:8px;flex-wrap:wrap">
      {#each EFFECTS as [v, label] (v)}<button class="pill" class:on={app.look.effect === v} onclick={() => (app.look.effect = v)}>{label}</button>{/each}
    </div></div>
    <div><h2 style="margin:0 0 10px;font-size:15px">Thème de l'app</h2><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px">
      {#each Object.entries(THEMES) as [name, t] (name)}
        <button class="card" class:sel={app.look.themeName === name} onclick={() => { app.look.theme = t; app.look.themeName = name; app.look.code = toCode(t); codeMsg = '' }} style="cursor:pointer;padding:8px;background:{t.surface};color:{t.text};font:600 13px Inter,sans-serif;display:flex;flex-direction:column;gap:8px;align-items:stretch">
          <span style="height:40px;border-radius:8px;background:{t.bg};display:flex;align-items:flex-end;padding:6px;gap:4px"><span style="width:28px;height:8px;border-radius:4px;background:{t.accent}"></span><span style="width:16px;height:8px;border-radius:4px;background:{t.muted}"></span></span>{name}
        </button>
      {/each}
    </div></div>
    <div class="card flat" style="padding:14px;display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap"><h2 style="margin:0;font-size:15px"><label for="fz-code">Thème codable</label></h2><span style="font-size:12px;color:var(--muted)">Variables : bg, surface, surface2, border, field, text, muted, accent, on-accent, radius</span></div>
      <textarea id="fz-code" bind:value={app.look.code} rows="9" spellcheck="false" style="border-radius:12px;border:1px solid var(--field);background:var(--bg);color:var(--text);padding:12px 14px;font:13px/1.6 'JetBrains Mono',monospace;resize:vertical"></textarea>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <button class="btn" onclick={applyCode} style="background:var(--accent);color:var(--on-accent)">Appliquer</button>
        <button class="btn" onclick={resetCode} style="background:var(--surface2);color:var(--text)">Réinitialiser</button>
        {#key codeMsg}<span class="msg" style="font-size:13px;color:{codeOk ? 'var(--ok)' : 'var(--danger)'}">{codeMsg}</span>{/key}
      </div>
    </div>
  </div>
</section>
