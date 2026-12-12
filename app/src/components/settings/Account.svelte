<script lang="ts">
  // Compte : pseudo affiché, mot de passe, déconnexion (d'ici ou de partout).
  import { app } from '../../lib/store.svelte'
  import { ask } from '../../lib/ui-helpers.svelte'
  import { copyText } from '../../lib/notify'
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

  // ---------- admin : mot de passe oublié d'un ami, lien d'invitation de l'appli
  let admin = $state(false)
  let appCode = $state<string | null>(null)
  let who = $state('')
  let reset = $state<{ username: string; password: string } | null>(null)
  let adMsg = $state('')
  let copiedKey = $state('')
  $effect(() => { app.adminMe().then((r) => { admin = r.admin; appCode = r.invite_code }).catch(() => {}) })
  async function doReset(e: Event) {
    e.preventDefault()
    const u = who.trim().replace(/^@/, '').toLowerCase()
    if (!u) return
    adMsg = ''; reset = null
    if (!(await ask({ title: `Nouveau mot de passe pour @${u} ?`, text: 'Son ancien mot de passe ne marchera plus et ses appareils seront déconnectés. Tu lui donneras le nouveau.', ok: 'Réinitialiser', danger: true }))) return
    try { reset = await app.adminReset(u); who = '' } catch (x) { adMsg = (x as Error).message }
  }
  async function cp(key: string, text: string) { if (await copyText(text)) { copiedKey = key; setTimeout(() => (copiedKey = ''), 1600) } }
</script>

<form onsubmit={savePw} style="display:flex;flex-direction:column;gap:8px">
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

{#if admin}
  <section class="adm" aria-label="Admin">
    <h4>Tu es l'admin de ce serveur Fiscord</h4>
    <p>Un ami a oublié son mot de passe ? Donne-lui un nouveau mot de passe ici.</p>
    <form onsubmit={doReset} style="display:flex;gap:8px;flex-wrap:wrap">
      <label class="sr" for="adm-u">Pseudo de ton ami</label>
      <input id="adm-u" class="field" bind:value={who} placeholder="@pseudo" autocapitalize="none" autocomplete="off" spellcheck="false" style="flex:1;min-width:160px">
      <button class="btn" type="submit" disabled={!who.trim()} style="background:var(--surface2);color:var(--text)">Réinitialiser</button>
    </form>
    {#if adMsg}<span role="alert" style="font-size:13px;color:var(--danger)">{adMsg}</span>{/if}
    {#if reset}
      <p role="status">Nouveau mot de passe de @{reset.username} : <code>{reset.password}</code>
        <button class="btn sm" type="button" onclick={() => cp('pw', reset!.password)}>{copiedKey === 'pw' ? 'Copié !' : 'Copier'}</button><br>
        <small>Envoie-le-lui en privé. Il pourra le changer dans Paramètres → Confidentialité.</small></p>
    {/if}
    {#if appCode}
      <p>Lien d'invitation de l'appli (pour quelqu'un qui n'est dans aucun de tes serveurs) :<br><code>{app.server}/i/{appCode}</code>
        <button class="btn sm" type="button" onclick={() => cp('inv', `${app.server}/i/${appCode}`)}>{copiedKey === 'inv' ? 'Copié !' : 'Copier'}</button></p>
    {/if}
  </section>
{/if}

<style>
  .adm{display:flex;flex-direction:column;gap:8px;margin-top:14px;padding-top:12px;border-top:1px solid var(--border)}
  .adm h4{margin:0;font-size:14px}
  .adm p{margin:0;font-size:13px;color:var(--muted);line-height:1.6}
  .adm code{font:600 13px 'JetBrains Mono',monospace;color:var(--text);background:var(--bg);padding:3px 6px;border-radius:6px;overflow-wrap:anywhere}
  .btn.sm{height:32px;padding:0 10px;font-size:13px;background:var(--surface2);color:var(--text);margin-left:6px}
</style>
