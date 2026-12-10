<script lang="ts">
  // Jalon 1 : écran visuel avec des communautés d'exemple. Les vraies communautés arrivent au jalon 7.
  import Icon from '../components/Icon.svelte'
  import { ini, col } from '../lib/util'

  const COMS: [string, string, number, number, string[]][] = [
    ['Studio Rust', 'On code Fiscord ensemble, revues et coups de main.', 18, 42, ['annonces', 'général', 'aide-rust', 'revues', 'vocal']],
    ['Raid du vendredi', 'Sessions jeu en groupe, organisation des soirées.', 9, 27, ['planning', 'vocal-1', 'clips']],
    ['Lofi & Code', 'Musique calme et sessions de travail en silence.', 31, 120, ['playlist', 'focus', 'pause-café']],
    ['Cinéclub', 'Un film par semaine, débat le dimanche.', 6, 19, ['votes', 'critiques', 'spoilers']],
    ['Les Pixels', 'Dessin, pixel art et partage de créations.', 12, 58, ['galerie', 'défis', 'tutos']],
    ['Projet Fiscord', "Idées, maquettes et retours sur l'app.", 5, 6, ['idées', 'ui-ux', 'bugs', 'roadmap']],
  ]
  const NAMES = ['Léa', 'Hugo', 'Inès', 'Malo', 'Sacha', 'Yanis', 'Jade', 'Noé', 'Lina', 'Tom']
  let open = $state<number | null>(null)
</script>

<section class="scr">
  <div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px">
    <h1 style="margin:0;font:700 26px 'Space Grotesk',sans-serif">Communautés</h1>
    <span style="font-size:13px;font-weight:600;padding:6px 10px;border-radius:9px;background:var(--surface2);color:var(--text)">Aperçu : ces communautés sont des exemples</span>
  </div>
  <div class="g-com">
    {#each COMS as [name, desc, online, members, chans], i (name)}
      <article class="card com dn" class:open={open === i} style="animation-delay:{i * 45}ms;display:flex;flex-direction:column">
        <button onclick={() => (open = open === i ? null : i)} aria-expanded={open === i} style="all:unset;cursor:pointer;display:flex;align-items:stretch;min-height:112px;color:var(--text)">
          <span class="bn" style="width:96px;flex-shrink:0;background-color:{col(name)};display:grid;place-items:center;font:700 28px 'Space Grotesk',sans-serif;color:#0d0e12">{ini(name)}</span>
          <span style="flex:1;min-width:0;padding:12px 14px;display:flex;flex-direction:column;gap:6px">
            <span style="font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{name}</span>
            <span style="font-size:12px;color:var(--muted)"><span style="color:#5fd08a">●</span> {online} en ligne · {members} membres</span>
            <span style="font-size:13px;line-height:1.4;color:var(--muted)">{desc}</span>
          </span>
        </button>
        <div class="fbody"><div style="overflow:hidden;min-height:0">
          <div style="display:flex;flex-direction:column;gap:12px;border-top:1px solid var(--border);padding:14px 16px">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              {#each chans as ch, j (ch)}<button class="chip" style="animation-delay:{j * 50}ms"># {ch}</button>{/each}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
              <span style="display:flex;padding-left:8px">
                {#each NAMES.slice(i, i + 5) as n (n)}<span style="width:32px;height:32px;margin-left:-8px;border-radius:50%;border:2px solid var(--surface);display:grid;place-items:center;font-size:12px;font-weight:700;background:{col(n)};color:#0d0e12">{ini(n)}</span>{/each}
              </span>
              <button class="btn" disabled title="Les communautés arrivent bientôt" style="background:var(--surface2);color:var(--muted);cursor:not-allowed">Bientôt</button>
            </div>
          </div>
        </div></div>
        <button onclick={() => (open = open === i ? null : i)} aria-expanded={open === i} aria-label="Déplier ou replier {name}" style="width:100%;height:36px;border:0;border-top:1px solid var(--border);background:var(--surface2);color:var(--text);display:grid;place-items:center;cursor:pointer">
          <Icon name="chev" sw={2.2} cls="chev" />
        </button>
      </article>
    {/each}
  </div>
</section>
