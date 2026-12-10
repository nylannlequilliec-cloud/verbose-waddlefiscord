<script lang="ts">
  // Compte : pseudo affiché, mot de passe, déconnexion (d'ici ou de partout).
  import { app } from '../../lib/store.svelte'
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
