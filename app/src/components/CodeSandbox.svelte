<script lang="ts">
  // Code perso (HTML/CSS, sans JS) d'un profil : iframe sans allow-scripts ni allow-same-origin,
  // CSP stricte dans le document, rien de cliquable (pointer-events:none). Voir lib/profile.ts.
  import { srcdoc } from '../lib/profile'
  let { code, title = 'Code perso', style = '' }: { code: string; title?: string; style?: string } = $props()
  const doc = $derived(srcdoc(code))
</script>

<iframe sandbox="" srcdoc={doc} {title} tabindex="-1" aria-hidden="true" referrerpolicy="no-referrer" class="fz-sb" style={style}></iframe>

<style>
  .fz-sb{position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;background:transparent;color-scheme:normal}
</style>
