<script lang="ts">
  // Choisir une touche (appuyer-pour-parler : une touche seule) ou un raccourci (Ctrl/Maj/Alt + touche).
  import { app, keyName } from '../../lib/store.svelte'
  import { comboOf, comboName } from '../../lib/util'
  let { value, combo = false, onpick, label }: { value: string; combo?: boolean; onpick: (code: string, name: string) => void; label: string } = $props()
  let cap = $state(false)
  function start() { cap = true; app.capturingKey = true }
  function stop() { cap = false; app.capturingKey = false }
  $effect(() => stop)
  function key(e: KeyboardEvent) {
    if (!cap) return
    e.preventDefault(); e.stopPropagation()
    if (e.key === 'Escape') { stop(); return }
    if (combo) {
      const c = comboOf(e)
      if (!c) return
      onpick(c, comboName(c))
    } else onpick(e.code, e.key.length === 1 && e.key !== ' ' ? e.key.toUpperCase() : keyName(e.code))
    stop()
  }
  const shown = $derived(combo ? (value ? comboName(value) : 'Aucun') : (app.prefs.pttName || keyName(value)))
</script>

<svelte:window onkeydowncapture={key} />
<button class="btn key" class:cap onclick={() => (cap ? stop() : start())} onblur={stop} aria-live="polite" aria-label="{label} : {shown}">
  {cap ? 'Appuie sur une touche… (Échap : annuler)' : shown}
</button>

<style>
  .key{min-width:64px;background:var(--surface2);color:var(--text);font:700 14px 'JetBrains Mono',monospace;transition:background calc(.2s*var(--spd)) var(--ease),transform calc(.2s*var(--spd)) var(--ease)}
  .key.cap{background:var(--accent);color:var(--on-accent);font:600 13px Inter,sans-serif;animation:capt 1.2s var(--ease) infinite}
  @keyframes capt{0%,100%{transform:none}50%{transform:scale(1.04)}}
</style>
