<script lang="ts">
  import { app } from '../lib/store.svelte'
  import { normalizeServer } from '../lib/api'

  let mode = $state<'login' | 'register'>('login')
  let server = $state(app.server)
  let username = $state('')
  let display = $state('')
  let password = $state('')
  let invite = $state('')
  let show = $state(false)
  let err = $state('')
  let busy = $state(false)
  // L'adresse du serveur est rangée : presque personne n'a besoin de la changer.
  let editServer = $state(false)
  const host = $derived(normalizeServer(server).replace(/^https?:\/\//, '') || 'aucun serveur')

  /** Un lien d'invitation (https://serveur/i/CODE) remplit aussi l'adresse du serveur. */
  function readInvite() {
    const m = invite.trim().match(/^(https?:\/\/[^/\s]+)\/(?:i|invite)\/([A-Za-z0-9_-]+)/i)
    if (m) server = m[1]
  }

  async function submit(e: Event) {
    e.preventDefault()
    err = ''
    // Nos propres messages, en français (pas ceux du navigateur ou de Windows).
    if (!normalizeServer(server)) { editServer = true; err = "Indique l'adresse du serveur."; return }
    if (mode === 'register' && !invite.trim()) { err = "Colle le lien ou le code d'invitation qu'un ami t'a envoyé."; return }
    if (!username.trim()) { err = 'Choisis un pseudo.'; return }
    if (mode === 'register' && !/^[a-z0-9_.]{3,24}$/.test(username.trim().toLowerCase())) { err = 'Pseudo : 3 à 24 caractères, lettres sans accent, chiffres, _ ou .'; return }
    if (!password) { err = 'Tape ton mot de passe.'; return }
    if (mode === 'register' && password.length < 8) { err = `Le mot de passe doit faire au moins 8 caractères (là : ${password.length}).`; return }
    busy = true
    try {
      readInvite()
      await app.auth(mode, server, username.trim(), password, invite.trim(), display)
    } catch (x) {
      const m = (x as Error).message
      err = /accès refusé|code d'invitation/i.test(m) ? "Ce lien ou ce code d'invitation ne marche pas (faute de frappe, ou il a expiré). Demande-en un nouveau." : m
    } finally { busy = false }
  }
  const lbl = 'font-size:13px;font-weight:600;color:var(--muted)'
</script>

<div style="flex:1;display:grid;place-items:center;padding:20px;overflow:auto">
  <form class="card flat scr" onsubmit={submit} novalidate style="width:min(400px,100%);padding:24px;display:flex;flex-direction:column;gap:10px">
    <h1 style="margin:0 0 4px;font:700 28px 'Space Grotesk',sans-serif">Fiscord</h1>
    {#if app.notice}<p role="status" style="margin:0;font-size:13px;padding:8px 10px;border-radius:10px;background:var(--surface2)">{app.notice}</p>{/if}
    <div style="display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px">
      <button type="button" class="seg" class:on={mode === 'login'} style="flex:1" onclick={() => { mode = 'login'; err = '' }}>Connexion</button>
      <button type="button" class="seg" class:on={mode === 'register'} style="flex:1" onclick={() => { mode = 'register'; err = '' }}>Créer un compte</button>
    </div>
    {#if mode === 'register'}
      <label for="l-inv" style={lbl}>Lien ou code d'invitation</label>
      <input id="l-inv" class="field" bind:value={invite} oninput={readInvite} autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="https://…/i/K7PQ2M8A">
      <span style="font-size:12px;color:var(--muted);margin-top:-6px">Celui qu'un ami t'a envoyé. Avec un lien de serveur, tu y entres directement.</span>
    {/if}
    <label for="l-user" style={lbl}>Pseudo</label>
    <input id="l-user" class="field" bind:value={username} autocomplete="username" autocapitalize="none" spellcheck="false">
    {#if mode === 'register'}
      <span style="font-size:12px;color:var(--muted);margin-top:-6px">3 à 24 caractères : lettres minuscules, chiffres, _ ou . C'est ce que tes amis taperont pour t'ajouter.</span>
      <label for="l-disp" style={lbl}>Nom affiché (facultatif)</label>
      <input id="l-disp" class="field" bind:value={display} maxlength="32" placeholder="Ton prénom, par exemple">
    {/if}
    <label for="l-pw" style={lbl}>Mot de passe{#if mode === 'register'} <small style="font-weight:500">(8 caractères minimum)</small>{/if}</label>
    <span style="display:flex;gap:6px">
      <input id="l-pw" class="field" style="flex:1" type={show ? 'text' : 'password'} bind:value={password} autocomplete={mode === 'login' ? 'current-password' : 'new-password'}>
      <button type="button" class="btn" onclick={() => (show = !show)} aria-pressed={show} aria-label={show ? 'Masquer le mot de passe' : 'Afficher le mot de passe'} style="background:var(--surface2);color:var(--text);padding:0 12px">{show ? 'Masquer' : 'Voir'}</button>
    </span>
    {#if editServer}
      <label for="l-srv" style={lbl}>Adresse du serveur</label>
      <input id="l-srv" class="field" bind:value={server} autocomplete="url" autocapitalize="none" spellcheck="false" inputmode="url">
    {:else}
      <p style="margin:0;font-size:12px;color:var(--muted)">Serveur : {host} · <button type="button" class="lnk" onclick={() => (editServer = true)}>changer</button></p>
    {/if}
    {#if err}<p role="alert" class="msg" style="margin:0;font-size:13px;color:var(--danger)">{err}</p>{/if}
    <button class="btn" type="submit" disabled={busy} style="margin-top:6px;background:var(--accent);color:var(--on-accent);opacity:{busy ? 0.6 : 1}">{busy ? '…' : mode === 'login' ? 'Se connecter' : 'Créer mon compte'}</button>
  </form>
</div>

<style>
  .lnk{border:0;background:none;padding:6px 2px;color:var(--text);text-decoration:underline;font:inherit;cursor:pointer}
</style>
