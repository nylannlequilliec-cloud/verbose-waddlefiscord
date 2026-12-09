<script lang="ts">
  import { app } from '../lib/store.svelte'

  let mode = $state<'login' | 'register'>('login')
  let server = $state(app.server)
  let username = $state('')
  let display = $state('')
  let password = $state('')
  let invite = $state('')
  let err = $state('')
  let busy = $state(false)

  async function submit(e: Event) {
    e.preventDefault()
    busy = true; err = ''
    try { await app.auth(mode, server, username, password, invite, display) }
    catch (x) { err = (x as Error).message }
    finally { busy = false }
  }
  const field = 'height:44px;border-radius:12px;border:1px solid var(--field);background:var(--bg);color:var(--text);padding:0 14px;font:14px Inter,sans-serif'
</script>

<div style="flex:1;display:grid;place-items:center;padding:20px;overflow:auto">
  <form class="card flat scr" onsubmit={submit} style="width:min(400px,100%);padding:24px;display:flex;flex-direction:column;gap:12px">
    <h1 style="margin:0 0 4px;font:700 28px 'Space Grotesk',sans-serif">Fiscord</h1>
    <div style="display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px">
      <button type="button" class="seg" class:on={mode === 'login'} style="flex:1" onclick={() => (mode = 'login')}>Connexion</button>
      <button type="button" class="seg" class:on={mode === 'register'} style="flex:1" onclick={() => (mode = 'register')}>Créer un compte</button>
    </div>
    <label for="l-srv" style="font-size:13px;font-weight:600;color:var(--muted)">Adresse du serveur</label>
    <input id="l-srv" bind:value={server} required autocomplete="url" style={field}>
    <label for="l-user" style="font-size:13px;font-weight:600;color:var(--muted)">Pseudo</label>
    <input id="l-user" bind:value={username} required autocomplete="username" autocapitalize="none" style={field}>
    {#if mode === 'register'}
      <label for="l-disp" style="font-size:13px;font-weight:600;color:var(--muted)">Nom affiché (facultatif)</label>
      <input id="l-disp" bind:value={display} maxlength="32" style={field}>
    {/if}
    <label for="l-pw" style="font-size:13px;font-weight:600;color:var(--muted)">Mot de passe</label>
    <input id="l-pw" type="password" bind:value={password} required minlength={mode === 'register' ? 8 : undefined} autocomplete={mode === 'login' ? 'current-password' : 'new-password'} style={field}>
    {#if mode === 'register'}
      <label for="l-inv" style="font-size:13px;font-weight:600;color:var(--muted)">Code d'invitation</label>
      <input id="l-inv" bind:value={invite} required style={field}>
    {/if}
    {#if err}<p role="alert" class="msg" style="margin:0;font-size:13px;color:#ff8a8a">{err}</p>{/if}
    <button class="btn" type="submit" disabled={busy} style="margin-top:6px;background:var(--accent);color:var(--on-accent);opacity:{busy ? 0.6 : 1}">{busy ? '…' : mode === 'login' ? 'Se connecter' : 'Créer mon compte'}</button>
  </form>
</div>
