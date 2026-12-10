<script lang="ts" module>
  import { desktop } from '../lib/desktop'
  /** Fenêtre Windows/Mac/Linux de l'app (pas Android, pas navigateur) : on dessine nos propres boutons. */
  export const desktopApp = desktop
</script>

<script lang="ts">
  // Boutons réduire / agrandir / fermer, au style Fiscord (la barre de titre de Windows est retirée).
  // Le × demande la fermeture ; c'est le côté natif qui la change en « réduire dans la zone de
  // notification » quand le réglage est allumé (Alt+F4 fait pareil).
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import { app } from '../lib/store.svelte'

  const win = desktopApp ? getCurrentWindow() : null
  let max = $state(false)
  const toTray = $derived(app.prefs.closeTray && app.trayOk)
  async function sync() { max = (await win?.isMaximized()) ?? false }
  $effect(() => {
    if (!win) return
    sync()
    const p = win.onResized(sync)
    return () => { p.then((off) => off()) }
  })
</script>

{#if win}
  <span class="wctl">
    <button onclick={() => win.minimize()} aria-label="Réduire" title="Réduire">
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 7h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>
    </button>
    <button onclick={() => win.toggleMaximize()} aria-label={max ? 'Restaurer' : 'Agrandir'} title={max ? 'Restaurer' : 'Agrandir'}>
      {#if max}
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="4.5" width="7.5" height="7.5" rx="2" /><path d="M4.5 4.5V4a2 2 0 0 1 2-2H10a2 2 0 0 1 2 2v3.5a2 2 0 0 1-2 2h-.5" /></svg>
      {:else}
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="2.5" width="9" height="9" rx="2.5" /></svg>
      {/if}
    </button>
    <button class="x" onclick={() => win.close()} aria-label={toTray ? 'Fermer (Fiscord reste dans la barre des tâches)' : 'Fermer'} title={toTray ? 'Fermer (Fiscord reste dans la zone de notification, à côté de l\'heure)' : 'Fermer'}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>
    </button>
  </span>
{/if}

<style>
  .wctl{display:flex;align-items:center;gap:4px;margin-left:4px;padding-left:12px;border-left:1px solid var(--border)}
  .wctl button{width:38px;height:38px;border:0;border-radius:12px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;transition:background calc(.25s*var(--spd)) var(--ease),color .2s,transform calc(.25s*var(--spd)) var(--ease)}
  .wctl button:hover{background:var(--surface2);color:var(--text);transform:scale(1.08)}
  .wctl button.x:hover{background:#e5484d;color:#fff}
  .wctl button:active{transform:scale(.94)}
</style>
