<script lang="ts">
  // Thèmes prêts, couleur d'accent, et thème codable (variables seulement, jamais de CSS libre).
  import { app } from '../../lib/store.svelte'
  import { THEMES, toCode, parseThemeCode, contrast, onColor } from '../../lib/theme'
  let { part }: { part: 'themes' | 'accent' | 'code' } = $props()
  let codeMsg = $state('')
  let codeOk = $state(true)
  const SW = ['#ff6b4a', '#ff7a3d', '#ffd36b', '#3fbf7f', '#6fd3c1', '#38e1ff', '#1f6fe0', '#ff6fa8', '#e5484d', '#c2410c']

  function pick(name: string) {
    const t = THEMES[name]
    app.look.theme = t; app.look.themeName = name; app.look.code = toCode(t); codeMsg = ''
  }
  function accent(c: string) {
    app.look.theme = { ...app.look.theme, accent: c, 'on-accent': onColor(c) }
    app.look.themeName = 'Perso'
    app.look.code = toCode(app.look.theme)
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
  function resetCode() { pick('Nuit'); codeOk = true; codeMsg = 'Thème remis à zéro' }
</script>

{#if part === 'themes'}
  <div class="tg">
    {#each Object.entries(THEMES) as [name, t] (name)}
      <button class="card" class:sel={app.look.themeName === name} onclick={() => pick(name)} style="cursor:pointer;padding:8px;background:{t.surface};color:{t.text};font:600 13px Inter,sans-serif;display:flex;flex-direction:column;gap:8px;align-items:stretch">
        <span style="height:40px;border-radius:8px;background:{t.bg};display:flex;align-items:flex-end;padding:6px;gap:4px"><span style="width:28px;height:8px;border-radius:4px;background:{t.accent}"></span><span style="width:16px;height:8px;border-radius:4px;background:{t.muted}"></span></span>{name}
      </button>
    {/each}
  </div>
{:else if part === 'accent'}
  <div class="ac">
    <input type="color" value={app.look.theme.accent.startsWith('#') ? app.look.theme.accent.slice(0, 7) : '#ff6b4a'} oninput={(e) => accent(e.currentTarget.value)} aria-label="Couleur d'accent">
    {#each SW as c (c)}<button class="swc" class:on={app.look.theme.accent === c} style="background:{c}" aria-label="Accent {c}" onclick={() => accent(c)}></button>{/each}
  </div>
{:else}
  <div style="display:flex;flex-direction:column;gap:10px">
    <span style="font-size:12px;color:var(--muted)">Variables : bg, surface, surface2, border, field, text, muted, accent, on-accent, radius</span>
    <textarea id="fz-code" aria-label="Thème codable" bind:value={app.look.code} rows="9" spellcheck="false" style="border-radius:12px;border:1px solid var(--field);background:var(--bg);color:var(--text);padding:12px 14px;font:13px/1.6 'JetBrains Mono',monospace;resize:vertical"></textarea>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button class="btn" onclick={applyCode} style="background:var(--accent);color:var(--on-accent)">Appliquer</button>
      <button class="btn" onclick={resetCode} style="background:var(--surface2);color:var(--text)">Réinitialiser</button>
      {#key codeMsg}<span class="msg" style="font-size:13px;color:{codeOk ? 'var(--ok)' : 'var(--danger)'}">{codeMsg}</span>{/key}
    </div>
  </div>
{/if}

<style>
  .tg{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:10px}
  .ac{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .ac input{width:48px;height:40px;border:0;padding:0;background:none;cursor:pointer}
  .swc{width:32px;height:32px;border-radius:50%;border:2px solid var(--surface);box-shadow:0 0 0 1px var(--border);cursor:pointer;transition:transform calc(.2s*var(--spd)) var(--ease)}
  .swc:hover{transform:scale(1.15)}
  .swc.on{box-shadow:0 0 0 2px var(--text);transform:scale(1.1)}
</style>
