<script lang="ts">
  // Squelettes de chargement (façon Discord) : la forme de ce qui arrive, avec un reflet qui passe.
  // kind : 'msgs' = messages d'un chat, 'rows' = liste de personnes, 'cards' = cartes, 'page' = page de réglages.
  let { kind = 'rows', n = 6, label = 'Chargement' }: { kind?: 'msgs' | 'rows' | 'cards' | 'page'; n?: number; label?: string } = $props()
  // Largeurs variées mais stables (pas de hasard : pas de saut entre deux affichages).
  const W = [62, 38, 74, 46, 55, 30, 68, 42]
</script>

<div class="skel skin k-{kind}" role="status" aria-label="{label}…" aria-busy="true">
  {#if kind === 'msgs'}
    {#each { length: n } as _, i (i)}
      {@const me = i % 3 === 1}
      <div class="m" class:me>
        <span class="sk c av"></span>
        <span class="col">
          {#if !me}<span class="sk" style="width:{90 + (i * 23) % 60}px;height:10px"></span>{/if}
          <span class="sk" style="width:{W[i % W.length]}%"></span>
          {#if i % 2 === 0}<span class="sk" style="width:{W[(i + 3) % W.length] - 8}%"></span>{/if}
        </span>
      </div>
    {/each}
  {:else if kind === 'rows'}
    {#each { length: n } as _, i (i)}
      <div class="r"><span class="sk c" style="width:40px;height:40px"></span><span class="col"><span class="sk" style="width:{W[i % W.length] + 10}%"></span><span class="sk" style="width:{W[(i + 2) % W.length] - 6}%;height:9px"></span></span></div>
    {/each}
  {:else if kind === 'cards'}
    {#each { length: n } as _, i (i)}
      <div class="cd"><span class="sk c" style="width:44px;height:44px"></span><span class="col"><span class="sk" style="width:{W[i % W.length] + 12}%"></span><span class="sk" style="width:40%;height:9px"></span></span><span class="sk" style="width:84px;height:36px;border-radius:11px"></span></div>
    {/each}
  {:else}
    <div class="pg">
      <span class="sk" style="width:180px;height:22px"></span>
      {#each { length: n } as _, i (i)}
        <div class="r"><span class="col"><span class="sk" style="width:{W[i % W.length] - 10}%"></span><span class="sk" style="width:{W[(i + 4) % W.length]}%;height:9px"></span></span><span class="sk" style="width:46px;height:26px;border-radius:13px"></span></div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .skel { display: flex; flex-direction: column; gap: 18px; width: 100%; min-width: 0 }
  .k-msgs { margin-top: auto; padding: 4px 2px }
  .m { display: flex; gap: 12px; align-items: flex-start }
  .m.me { flex-direction: row-reverse }
  .m.me .col { align-items: flex-end }
  .av { width: 36px; height: 36px }
  .col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px }
  .col .sk { height: 12px }
  .r { display: flex; gap: 12px; align-items: center }
  .k-rows { gap: 14px; padding: 6px 4px }
  .k-cards { gap: 10px }
  .cd { display: flex; gap: 12px; align-items: center; padding: 12px 14px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--surface) }
  .pg { display: flex; flex-direction: column; gap: 22px; padding: 8px 4px }
</style>
