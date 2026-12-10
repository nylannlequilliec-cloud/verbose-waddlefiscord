<script lang="ts">
  // Petit éditeur de code : numéros de ligne, Tab = 2 espaces, compteur de taille (8 Ko max).
  import { codeSize, MAX_CODE } from '../lib/profile'
  let { value = $bindable(), label, rows = 10 }: { value: string; label: string; rows?: number } = $props()
  let ta = $state<HTMLTextAreaElement>()
  let gut = $state<HTMLDivElement>()
  const lines = $derived(Math.max(rows, value.split('\n').length))
  const size = $derived(codeSize(value))
  function key(e: KeyboardEvent) {
    if (e.key !== 'Tab' || e.shiftKey || !ta) return
    e.preventDefault()
    const { selectionStart: a, selectionEnd: b } = ta
    value = value.slice(0, a) + '  ' + value.slice(b)
    requestAnimationFrame(() => ta?.setSelectionRange(a + 2, a + 2))
  }
</script>

<div class="ce">
  <div class="gut" bind:this={gut} aria-hidden="true">{#each { length: lines } as _, i (i)}<span>{i + 1}</span>{/each}</div>
  <textarea bind:this={ta} bind:value {rows} spellcheck="false" autocapitalize="off" aria-label={label} onkeydown={key} onscroll={() => { if (gut && ta) gut.scrollTop = ta.scrollTop }}></textarea>
</div>
<div class="sz" class:over={size > MAX_CODE}>{(size / 1024).toFixed(1).replace('.', ',')} / 8 Ko{size > MAX_CODE ? ' · trop long, la fin sera coupée' : ''}</div>

<style>
  .ce{display:flex;border:1px solid var(--field);border-radius:12px;background:var(--bg);overflow:hidden;font:12.5px/1.6 'JetBrains Mono',monospace}
  .gut{flex-shrink:0;padding:10px 8px;text-align:right;color:var(--muted);opacity:.6;overflow:hidden;user-select:none;display:flex;flex-direction:column;min-width:34px}
  .gut span{height:1.6em}
  textarea{flex:1;min-width:0;border:0;background:transparent;color:var(--text);padding:10px 12px 10px 4px;font:inherit;resize:vertical;white-space:pre;overflow:auto;tab-size:2;min-height:12em}
  .sz{font:11px 'JetBrains Mono',monospace;color:var(--muted);text-align:right;margin-top:4px}
  .sz.over{color:var(--danger)}
</style>
