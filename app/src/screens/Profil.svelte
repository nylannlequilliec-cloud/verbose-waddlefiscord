<script lang="ts">
  // Paramètres > Mon profil : l'éditeur, avec l'aperçu exact de la carte que voient les autres.
  import { app } from '../lib/store.svelte'
  import { DEFAULT_GRAD, type Grad } from '../lib/theme'
  import { untrack } from 'svelte'
  import { DECOS, EFFECTS, TEMPLATES, MAX_CODE, toWebp, type Banner, type Profile, type ProfilePatch } from '../lib/profile'
  import ProfileBody from '../components/ProfileBody.svelte'
  import GradientEditor from '../components/GradientEditor.svelte'
  import CodeEditor from '../components/CodeEditor.svelte'
  import Avatar from '../components/Avatar.svelte'
  import Deco from '../components/Deco.svelte'
  import Effect from '../components/Effect.svelte'

  type Draft = Required<Pick<Profile, 'bio' | 'pronouns' | 'deco' | 'effect' | 'custom_deco_code' | 'custom_effect_code' | 'custom_banner_code'>> & {
    display_name: string; accent: string; banner: Banner | null; avatar_url: string | null; avatar_id?: string | null
  }
  function fromProfile(): Draft {
    const p = app.me ? app.profileOf(app.me.id) : null
    // Bannière en dégradé : toujours avec arrêts et forme (comme l'éditeur la renvoie).
    let banner = p?.banner ?? null
    if (banner?.kind === 'gradient') { const g = toGrad(banner); banner = { kind: 'gradient', colors: g.stops.map((s) => s.c), angle: g.angle, stops: g.stops.map((s) => Math.round(s.p)), shape: g.type } }
    return {
      display_name: app.me?.display_name ?? '', bio: p?.bio ?? app.look.bio ?? '', pronouns: p?.pronouns ?? '',
      accent: p?.accent ?? '#ff6b4a', banner, avatar_url: p?.avatar_url ?? null,
      deco: p?.deco ?? app.look.deco ?? 'none', effect: p?.effect ?? app.look.effect ?? 'none',
      custom_deco_code: p?.custom_deco_code ?? '', custom_effect_code: p?.custom_effect_code ?? '', custom_banner_code: p?.custom_banner_code ?? '',
    }
  }
  let base = $state(fromProfile())
  let d = $state(fromProfile())
  // Le profil arrive du serveur après coup : on recharge le brouillon s'il n'a pas été touché.
  $effect(() => { const p = app.me && app.profiles[app.me.id]; if (p && untrack(() => !dirty)) untrack(resetFrom) })
  function resetFrom() { base = fromProfile(); d = fromProfile(); bannerMode = d.banner?.kind ?? 'none'; grad = toGrad(d.banner) }
  $effect(() => { if (app.me) app.loadProfile(app.me.id) })
  const dirty = $derived(JSON.stringify(d) !== JSON.stringify(base))

  // Bannière en dégradé : on garde un Grad pour l'éditeur.
  function toGrad(b: Banner | null): Grad {
    if (b?.kind !== 'gradient') return structuredClone(DEFAULT_GRAD)
    const n = b.colors.length
    return { type: b.shape ?? 'linear', angle: b.angle ?? 135, stops: b.colors.map((c, i) => ({ c, p: b.stops?.[i] ?? (n > 1 ? (i / (n - 1)) * 100 : 0) })) }
  }
  let grad = $state(untrack(() => toGrad(d.banner)))
  let bannerMode = $state<'none' | 'gradient' | 'image'>(untrack(() => d.banner?.kind ?? 'none'))
  $effect(() => {
    if (bannerMode !== 'gradient') return
    const st = [...grad.stops].sort((a, b) => a.p - b.p)
    d.banner = { kind: 'gradient', colors: st.map((s) => s.c), angle: grad.angle, stops: st.map((s) => Math.round(s.p)), shape: grad.type }
  })
  $effect(() => { if (bannerMode === 'none') d.banner = null })

  // Aperçu du code : mis à jour 300 ms après la frappe (l'iframe se recharge à chaque changement).
  let codeTab = $state<'deco' | 'effect' | 'banner'>('deco')
  let live = $state(untrack(() => ({ deco: d.custom_deco_code, effect: d.custom_effect_code, banner: d.custom_banner_code })))
  $effect(() => {
    const v = { deco: d.custom_deco_code, effect: d.custom_effect_code, banner: d.custom_banner_code }
    const t = setTimeout(() => (live = v), 300)
    return () => clearTimeout(t)
  })
  const CODE_KEY = { deco: 'custom_deco_code', effect: 'custom_effect_code', banner: 'custom_banner_code' } as const
  const CODE_LABEL = { deco: "Décoration d'avatar", effect: 'Effet de profil', banner: 'Bannière' }

  let avatarPreview = $state<string | undefined>(undefined)
  const preview = $derived({
    ...(app.me ? app.profileOf(app.me.id) : {}), ...d,
    avatar_url: d.avatar_url, custom_deco_code: live.deco, custom_effect_code: live.effect, custom_banner_code: live.banner,
  } as Profile)

  let busy = $state('')
  let msg = $state('')
  async function pickImage(kind: 'avatar' | 'banner', e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0]
    ;(e.currentTarget as HTMLInputElement).value = ''
    if (!f) return
    if (!/^image\//.test(f.type)) { app.toast('Choisis une image'); return }
    busy = kind
    try {
      const blob = kind === 'avatar' ? await toWebp(f, 512, 1) : await toWebp(f, 1200, 3)
      const local = URL.createObjectURL(blob)
      if (kind === 'avatar') avatarPreview = local
      const up = await app.uploadImage(blob, kind + '.webp')
      if (kind === 'avatar') { d.avatar_id = up.id; d.avatar_url = up.url }
      else { bannerMode = 'image'; d.banner = { kind: 'image', upload_id: up.id, url: up.url } }
    } catch (x) {
      avatarPreview = undefined
      app.toast('Envoi impossible : ' + (x as Error).message)
    } finally { busy = '' }
  }
  function removeAvatar() { d.avatar_id = null; d.avatar_url = null; avatarPreview = undefined }

  async function save() {
    busy = 'save'; msg = ''
    try {
      if (d.display_name.trim() && d.display_name !== base.display_name) await app.rename(d.display_name.trim())
      const patch: ProfilePatch = {}
      for (const k of ['bio', 'pronouns', 'accent', 'deco', 'effect', 'custom_deco_code', 'custom_effect_code', 'custom_banner_code'] as const) {
        if (d[k] !== base[k]) (patch as Record<string, unknown>)[k] = k.startsWith('custom') ? d[k].slice(0, MAX_CODE) : d[k]
      }
      if (JSON.stringify(d.banner) !== JSON.stringify(base.banner)) patch.banner = d.banner
      if (d.avatar_id !== undefined && d.avatar_url !== base.avatar_url) patch.avatar_id = d.avatar_id
      if (Object.keys(patch).length) await app.saveProfile(patch)
      // Ce qui reste aussi sur cet appareil (anciennes versions).
      app.look.bio = d.bio; app.look.deco = d.deco; app.look.effect = d.effect
      base = structuredClone($state.snapshot(d))
      msg = 'Profil enregistré'
    } catch (x) { msg = (x as Error).message } finally { busy = '' }
  }
  function cancel() { d = structuredClone($state.snapshot(base)); bannerMode = d.banner?.kind ?? 'none'; grad = toGrad(d.banner); avatarPreview = undefined }
</script>

<div class="ped">
  <div class="pvw">
    <h3 class="lbl">Aperçu (ce que voient les autres)</h3>
    <ProfileBody p={preview} preview avatarSrc={avatarPreview} />
    {#if dirty || msg}
      <div class="savebar" class:on={dirty}>
        {#if dirty}<span>Modifications pas encore enregistrées</span>{:else}<span role="status">{msg}</span>{/if}
        {#if dirty}<button class="btn ghost" onclick={cancel}>Annuler</button><button class="btn pr" onclick={save} disabled={!!busy}>{busy === 'save' ? 'Un instant…' : 'Enregistrer'}</button>{/if}
      </div>
    {/if}
  </div>

  <div class="grid">
    <section class="card flat box">
      <h3>Identité</h3>
      <label class="fl"><span>Pseudo affiché</span><input class="field" bind:value={d.display_name} maxlength="32"></label>
      <label class="fl"><span>Pronoms</span><input class="field" bind:value={d.pronouns} maxlength="40" placeholder="il/lui, elle/elle, iel…"></label>
      <label class="fl"><span>Bio <small>{d.bio.length}/190</small></span><textarea class="field ta" bind:value={d.bio} maxlength="190" rows="3" placeholder="Quelques mots sur toi"></textarea></label>
    </section>

    <section class="card flat box">
      <h3>Avatar</h3>
      <div class="row">
        <Avatar name={d.display_name || 'Toi'} seed={app.me?.id ?? ''} id={app.me?.id} size={72} font={24} deco="none" src={avatarPreview ?? (d.avatar_url ? app.fileUrl(d.avatar_url) : undefined)} />
        <div class="col">
          <label class="btn pr file">{busy === 'avatar' ? 'Envoi…' : 'Changer l\'avatar'}<input type="file" accept="image/*" onchange={(e) => pickImage('avatar', e)} hidden></label>
          {#if d.avatar_url || avatarPreview}<button class="btn ghost" onclick={removeAvatar}>Retirer</button>{/if}
          <small>Recadré en carré, envoyé en WebP (512 px max).</small>
        </div>
      </div>
      <h3 style="margin-top:6px">Couleur d'accent du profil</h3>
      <div class="row"><input type="color" bind:value={d.accent} aria-label="Couleur d'accent du profil" class="cpick"><code>{d.accent}</code></div>
    </section>

    <section class="card flat box wide">
      <h3>Bannière</h3>
      <span class="segs">
        {#each [['none', 'Couleur du profil'], ['gradient', 'Dégradé'], ['image', 'Image']] as [k, l] (k)}<button class="seg" class:on={bannerMode === k} onclick={() => (bannerMode = k as typeof bannerMode)}>{l}</button>{/each}
      </span>
      {#if bannerMode === 'gradient'}<GradientEditor bind:value={grad} label="Bannière" height={84} />
      {:else if bannerMode === 'image'}
        <label class="btn pr file" style="align-self:flex-start">{busy === 'banner' ? 'Envoi…' : 'Choisir une image'}<input type="file" accept="image/*" onchange={(e) => pickImage('banner', e)} hidden></label>
        <small>Recadrée en 3:1, WebP 1200 px max.</small>
      {/if}
    </section>

    <section class="card flat box wide">
      <h3>Décoration d'avatar</h3>
      <div class="picks">
        {#each DECOS as [k, l] (k)}
          <button class="pick" class:on={d.deco === k} onclick={() => (d.deco = k)} aria-pressed={d.deco === k}>
            <span class="mini">{#if k !== 'none' && k !== 'custom'}<Deco kind={k} size={40} />{/if}<span class="dot0">{k === 'custom' ? '</>' : ''}</span></span>{l}
          </button>
        {/each}
      </div>
    </section>

    <section class="card flat box wide">
      <h3>Effet de profil</h3>
      <div class="picks">
        {#each EFFECTS as [k, l] (k)}
          <button class="pick fxp" class:on={d.effect === k} onclick={() => (d.effect = k)} aria-pressed={d.effect === k}>
            <span class="mini sq">{#if k !== 'none' && k !== 'custom'}<Effect kind={k} />{/if}{#if k === 'custom'}<b>&lt;/&gt;</b>{/if}</span>{l}
          </button>
        {/each}
      </div>
    </section>

    <section class="card flat box full">
      <div class="ch">
        <h3>Code perso <small>HTML + CSS, sans JavaScript · affiché dans un bac à sable, sans accès à Internet (images en data: seulement)</small></h3>
        <span class="segs">{#each ['deco', 'effect', 'banner'] as const as k (k)}<button class="seg" class:on={codeTab === k} onclick={() => (codeTab = k)}>{CODE_LABEL[k]}</button>{/each}</span>
      </div>
      <div class="cw">
        <div class="cl">
          <CodeEditor bind:value={d[CODE_KEY[codeTab]]} label="Code : {CODE_LABEL[codeTab]}" />
          <div class="row">
            <button class="btn ghost" onclick={() => (d[CODE_KEY[codeTab]] = TEMPLATES[codeTab])}>Modèle de départ</button>
            <button class="btn ghost" onclick={() => (d[CODE_KEY[codeTab]] = '')}>Vider</button>
            {#if codeTab === 'deco' && d.deco !== 'custom'}<button class="btn pr" onclick={() => (d.deco = 'custom')}>Utiliser comme décoration</button>{/if}
            {#if codeTab === 'effect' && d.effect !== 'custom'}<button class="btn pr" onclick={() => (d.effect = 'custom')}>Utiliser comme effet</button>{/if}
          </div>
        </div>
        <p class="hint">
          {#if codeTab === 'deco'}La zone fait 130 % de l'avatar, l'avatar est au centre. Choisis « Mon code » dans Décoration pour l'afficher.
          {:else if codeTab === 'effect'}Couvre toute la carte de profil. Choisis « Mon code » dans Effet pour l'afficher.
          {:else}Posé par-dessus la bannière (dégradé ou image). Vide = rien.{/if}
          Les animations CSS (@keyframes) marchent ; les scripts, liens externes et @import sont retirés.
        </p>
      </div>
    </section>
  </div>
</div>

<style>
  .ped{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap}
  .pvw{flex:0 0 330px;max-width:100%;position:sticky;top:0;display:flex;flex-direction:column;gap:10px}
  .lbl{margin:0;font-size:12px;color:var(--muted);font-weight:600}
  .grid{flex:1 1 480px;min-width:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr));gap:14px;align-items:start}
  .box{padding:14px 16px;display:flex;flex-direction:column;gap:10px}
  .wide{grid-column:span 2}
  .full{grid-column:1/-1}
  h3{margin:0;font-size:15px}
  h3 small{display:block;font-weight:500;font-size:12px;color:var(--muted);margin-top:2px}
  .fl{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600;color:var(--muted)}
  .fl small{font-weight:500;float:right}
  .ta{height:auto;padding:10px 14px;resize:vertical;font:14px Inter,sans-serif}
  .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
  .col{display:flex;flex-direction:column;gap:6px;align-items:flex-start}
  small{font-size:12px;color:var(--muted)}
  .btn.pr{background:var(--accent);color:var(--on-accent)}
  .btn.ghost{background:var(--surface2);color:var(--text)}
  .file{display:inline-flex;align-items:center;cursor:pointer}
  .cpick{width:52px;height:40px;border:0;padding:0;background:none;cursor:pointer}
  code{font:13px 'JetBrains Mono',monospace;color:var(--muted)}
  .segs{display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px;flex-wrap:wrap;align-self:flex-start}
  .picks{display:flex;gap:8px;flex-wrap:wrap}
  .pick{display:flex;flex-direction:column;align-items:center;gap:8px;width:96px;padding:10px 6px;border-radius:14px;border:1px solid var(--border);background:var(--surface2);color:var(--text);font:600 12px Inter,sans-serif;cursor:pointer;transition:transform calc(.25s*var(--spd)) var(--ease),border-color .2s}
  .pick:hover{transform:translateY(-3px)}
  .pick.on{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent)}
  .mini{position:relative;width:40px;height:40px;border-radius:50%;isolation:isolate;display:grid;place-items:center}
  .dot0{position:relative;z-index:1;width:40px;height:40px;border-radius:50%;background:#c9cddb;color:#0d0e12;display:grid;place-items:center;font:700 11px 'JetBrains Mono',monospace}
  .mini.sq{width:72px;height:44px;border-radius:10px;background:var(--bg);overflow:hidden;color:var(--muted)}
  .ch{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap}
  .cw{display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start}
  .cl{flex:3 1 380px;min-width:0;display:flex;flex-direction:column;gap:8px}
  .hint{flex:1 1 200px;margin:0;font-size:13px;color:var(--muted);line-height:1.5}
  .savebar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;border-radius:14px;background:var(--surface);border:1px solid var(--border);font-size:13px;animation:up calc(.4s*var(--spd)) var(--ease) both}
  .savebar.on{border-color:var(--accent)}
  .savebar span{flex:1 1 140px}
  @media(max-width:760px){.wide{grid-column:auto}.pvw{position:static;flex-basis:100%}}
</style>
