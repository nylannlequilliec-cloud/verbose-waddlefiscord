<script lang="ts">
  import { app } from '../lib/store.svelte'

  let mode = $state<'login' | 'register'>('login')
  let server = $state(app.server)
  let username = $state('')
  let display = $state('')
  let password = $state('')
  let password2 = $state('')
  let invite = $state('')
  let show = $state(false)
  let err = $state('')
  let busy = $state(false)

  async function submit(e: Event) {
    e.preventDefault()
    err = ''
    if (mode === 'register' && password !== password2) { err = 'Les deux mots de passe ne sont pas identiques.'; return }
    busy = true
    try { await app.auth(mode, server, username, password, invite, display) }
    catch (x) { err = (x as Error).message }
    finally { busy = false }
  }
  const lbl = 'font-size:13px;font-weight:600;color:var(--muted)'
</script>

<div style="flex:1;display:grid;place-items:center;padding:20px;overflow:auto">
  <form class="card flat scr" onsubmit={submit} style="width:min(400px,100%);padding:24px;display:flex;flex-direction:column;gap:10px">
    <h1 style="margin:0 0 4px;font:700 28px 'Space Grotesk',sans-serif">Fiscord</h1>
    {#if app.notice}<p role="status" style="margin:0;font-size:13px;padding:8px 10px;border-radius:10px;background:var(--surface2)">{app.notice}</p>{/if}
    <div style="display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px">
      <button type="button" class="seg" class:on={mode === 'login'} style="flex:1" onclick={() => (mode = 'login')}>Connexion</button>
      <button type="button" class="seg" class:on={mode === 'register'} style="flex:1" onclick={() => (mode = 'register')}>Créer un compte</button>
    </div>
    <label for="l-srv" style={lbl}>Adresse du serveur</label>
    <input id="l-srv" class="field" bind:value={server} required autocomplete="url" autocapitalize="none" spellcheck="false" inputmode="url">
    <label for="l-user" style={lbl}>Pseudo</label>
    <input id="l-user" class="field" bind:value={username} required autocomplete="username" autocapitalize="none" spellcheck="false">
    {#if mode === 'register'}
      <span style="font-size:12px;color:var(--muted);margin-top:-6px">3 à 24 caractères : lettres minuscules, chiffres, _ ou . C'est ce que tes amis taperont pour t'ajouter.</span>
      <label for="l-disp" style={lbl}>Nom affiché (facultatif)</label>
      <input id="l-disp" class="field" bind:value={display} maxlength="32">
    {/if}
    <label for="l-pw" style={lbl}>Mot de passe</label>
    <span style="display:flex;gap:6px">
      <input id="l-pw" class="field" style="flex:1" type={show ? 'text' : 'password'} bind:value={password} required minlength={mode === 'register' ? 8 : undefined} autocomplete={mode === 'login' ? 'current-password' : 'new-password'}>
      <button type="button" class="btn" onclick={() => (show = !show)} aria-pressed={show} aria-label={show ? 'Masquer le mot de passe' : 'Afficher le mot de passe'} style="background:var(--surface2);color:var(--text);padding:0 12px">{show ? 'Masquer' : 'Voir'}</button>
    </span>
    {#if mode === 'register'}
      <label for="l-pw2" style={lbl}>Confirme le mot de passe</label>
      <input id="l-pw2" class="field" type={show ? 'text' : 'password'} bind:value={password2} required autocomplete="new-password">
      <label for="l-inv" style={lbl}>Code d'invitation</label>
      <input id="l-inv" class="field" bind:value={invite} required autocapitalize="none" autocomplete="off" spellcheck="false">
    {/if}
    {#if err}<p role="alert" class="msg" style="margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
    <button class="btn" type="submit" disabled={busy} style="margin-top:6px;background:var(--accent);color:var(--on-accent);opacity:{busy ? 0.6 : 1}">{busy ? '…' : mode === 'login' ? 'Se connecter' : 'Créer mon compte'}</button>
  </form>
</div>
