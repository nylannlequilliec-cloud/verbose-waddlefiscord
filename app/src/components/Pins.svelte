<script lang="ts">
  // Messages épinglés d'une discussion ou d'un salon (bouton 📌 de l'en-tête), comme Discord.
  import { app } from '../lib/store.svelte'
  import { P } from '../lib/perms'
  import type { Message } from '../lib/api'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import Skeleton from './Skeleton.svelte'
  import { CUSTOM_EMOJI } from '../lib/perms'

  let { convId, onclose }: { convId: string; onclose: () => void } = $props()
  let list = $state<Message[] | null>(null)
  const gid = $derived(app.chanCtx(convId)?.g.id)
  const canManage = $derived(app.convCan(convId, P.MANAGE_MESSAGES) || !gid)
  // Recharge quand un message de la discussion change d'état (épinglé / désépinglé ailleurs).
  const sig = $derived((app.msgs[convId] ?? []).filter((m) => m.pinned).map((m) => m.id).join())
  $effect(() => {
    void sig
    app.pins(convId).then((x) => (list = x)).catch((x) => { list = []; app.toast((x as Error).message) })
  })
  async function unpin(m: Message) {
    try { await app.pinMessage(m, false); list = list?.filter((x) => x.id !== m.id) ?? null } catch (x) { app.toast((x as Error).message) }
  }
  const text = (s: string) => s.replace(CUSTOM_EMOJI, ':$1:')
</script>

<div class="pins card flat" role="dialog" aria-label="Messages épinglés">
  <div class="ph"><Icon name="pin" size={18} /><b>Messages épinglés</b><span style="flex:1"></span><button class="x" onclick={onclose} aria-label="Fermer"><Icon name="x" size={16} /></button></div>
  <div class="pl">
    {#if list === null}<Skeleton kind="rows" n={3} label="Chargement des épingles" />
    {:else}
      {#each list as m, i (m.id)}
        <div class="pm it" style="animation-delay:{Math.min(i, 10) * 25}ms">
          <Avatar name={app.user(m.author_id)?.display_name ?? '?'} seed={m.author_id} id={m.author_id} size={32} border={0} />
          <div class="pb">
            <span class="pt"><b style="color:{app.colorIn(gid, m.author_id) ?? 'var(--text)'}">{app.nameIn(gid, m.author_id)}</b><span>{new Date(m.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}</span></span>
            {#if m.content}<p>{text(m.content)}</p>{/if}
            {#if m.attachments?.length}<p class="att"><Icon name="image" size={13} /> {m.attachments.length} fichier{m.attachments.length > 1 ? 's' : ''}</p>{/if}
          </div>
          {#if canManage}<button class="x" onclick={() => unpin(m)} title="Désépingler" aria-label="Désépingler"><Icon name="x" size={14} /></button>{/if}
        </div>
      {:else}
        <div class="none"><span style="font-size:34px">📌</span><b>Aucun message épinglé</b><span>{canManage ? 'Survole un message et choisis « Épingler » pour le garder ici.' : 'Les modos peuvent épingler les messages importants.'}</span></div>
      {/each}
    {/if}
  </div>
</div>

<style>
  .pins{width:min(420px,calc(100vw - 20px));max-height:min(520px,calc(100vh - 140px));display:flex;flex-direction:column;background:var(--surface2);box-shadow:0 22px 50px rgba(0,0,0,.5);overflow:hidden;animation:pi calc(.28s*var(--spd)) var(--ease)}
  @keyframes pi{from{opacity:0;transform:translateY(-8px) scale(.97)}}
  .ph{display:flex;align-items:center;gap:8px;padding:12px 12px 10px 14px;border-bottom:1px solid var(--border)}
  .pl{overflow:auto;padding:8px;display:flex;flex-direction:column;gap:6px}
  .pm{display:flex;gap:10px;align-items:flex-start;padding:10px;border-radius:12px;background:var(--surface)}
  .pb{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
  .pt{display:flex;align-items:baseline;gap:8px;font-size:14px}
  .pt span{font-size:12px;color:var(--muted)}
  p{margin:0;font-size:14px;line-height:1.4;white-space:pre-wrap;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:6;line-clamp:6;-webkit-box-orient:vertical;overflow:hidden}
  .att{display:flex;align-items:center;gap:5px;font-size:12px;color:var(--muted)}
  .x{width:28px;height:28px;flex-shrink:0;border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;display:grid;place-items:center}
  .x:hover{background:var(--bg);color:var(--text)}
  .none{display:flex;flex-direction:column;align-items:center;gap:6px;padding:26px 14px;text-align:center;font-size:13px;color:var(--muted)}
  .none b{color:var(--text);font-size:15px}
</style>
