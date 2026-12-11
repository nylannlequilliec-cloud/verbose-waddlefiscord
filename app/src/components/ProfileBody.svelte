<script lang="ts">
  // Contenu d'une carte de profil (la même pour la carte des autres et l'aperçu de l'éditeur).
  import { app } from '../lib/store.svelte'
  import { gradCss, onColor } from '../lib/theme'
  import { STATUS, type Profile, type Banner } from '../lib/profile'
  import Avatar from './Avatar.svelte'
  import Effect from './Effect.svelte'
  import CodeSandbox from './CodeSandbox.svelte'
  import Icon from './Icon.svelte'
  import { ask } from '../lib/ui-helpers.svelte'

  let { p, preview = false, avatarSrc = undefined, mutual = null }:
    { p: Profile; preview?: boolean; avatarSrc?: string; mutual?: number | null } = $props()

  const me = $derived(p.id === app.me?.id)
  const accent = $derived(p.accent || '#ff6b4a')
  const st = $derived(app.statusOf(p.id))
  const cs = $derived(me && preview ? app.customStatus : app.customOf(p.id))
  const isFriend = $derived(app.friends.friends.some((f) => f.id === p.id))
  const pending = $derived(app.friends.outgoing.some((f) => f.id === p.id))
  const incoming = $derived(app.friends.incoming.some((f) => f.id === p.id))
  // Effets animés des autres : désactivables (Accessibilité). Le sien reste visible dans l'aperçu.
  const fx = $derived(p.effect && p.effect !== 'none' && (preview || me || app.prefs.profileFx) ? p.effect : '')
  // Activité : dans quel appel (visible pour moi). La mienne seulement si « Montrer mon activité ».
  const inCall = $derived(me && !app.prefs.showActivity ? null : Object.values(app.voiceStates).find((v) => v.user_ids.includes(p.id))?.room_id ?? null)
  let busy = $state(false)

  function bannerBg(b: Banner | null | undefined) {
    if (b?.kind === 'gradient' && b.colors?.length) {
      const n = b.colors.length
      return gradCss({ type: b.shape ?? 'linear', angle: b.angle ?? 135, stops: b.colors.map((c, i) => ({ c, p: b.stops?.[i] ?? (n > 1 ? (i / (n - 1)) * 100 : 0) })) })
    }
    return `linear-gradient(135deg,${accent},color-mix(in srgb,${accent} 40%,#0d0e12))`
  }
  async function act(f: () => Promise<unknown>) {
    if (busy) return
    busy = true
    try { await f() } catch (x) { app.toast((x as Error).message) } finally { busy = false }
  }
  const message = () => act(async () => { app.closeProfile(); await app.openDm(p.id) })
  const call = () => act(async () => { app.closeProfile(); await app.openDm(p.id); if (app.conv) await app.joinCall(app.conv) })
  const addFriend = () => act(async () => { await app.requestFriend(p.username); app.toast('Demande d\'ami envoyée') })
  const accept = () => act(async () => { await app.acceptFriend(p.id); app.toast('Vous êtes amis') })
  const blocked = $derived(app.blockedIds.has(p.id))
  async function block() {
    if (!(await ask({ title: `Bloquer ${p.display_name} ?`, text: 'Il ne pourra plus t\'écrire en privé ni t\'appeler, et ses messages seront masqués dans les serveurs.', ok: 'Bloquer', danger: true }))) return
    act(async () => { await app.block(p.id); app.toast(`${p.display_name} est bloqué`) })
  }
  async function unfriend() {
    if (!(await ask({ title: `Retirer ${p.display_name} de tes amis ?`, ok: 'Retirer', danger: true }))) return
    act(async () => { await app.removeFriend(p.id); app.toast('Retiré de tes amis') })
  }
</script>

<article class="pcard" style="--pa:{accent};--on-pa:{onColor(accent)}" aria-label="Profil de {p.display_name}">
  {#if fx}<Effect kind={fx} code={p.custom_effect_code ?? ''} />{/if}
  <div class="bnr" style="background:{bannerBg(p.banner)}">
    {#if p.banner?.kind === 'image'}<img src={app.fileUrl(p.banner.url)} alt="" loading="lazy">{/if}
    {#if p.custom_banner_code}<CodeSandbox code={p.custom_banner_code} title="Bannière" />{/if}
  </div>
  <div class="head">
    <span class="avw"><Avatar name={p.display_name} seed={p.id} id={p.id} size={88} font={30} border={5} ring="var(--surface)" deco={p.deco} decoCode={p.custom_deco_code} src={avatarSrc} /></span>
    <span class="stb" title={STATUS[st][1]}><i style="background:{STATUS[st][0]}"></i>{STATUS[st][1]}</span>
  </div>
  <div class="body">
    <h2>{p.display_name}</h2>
    <p class="un">@{p.username}{#if p.pronouns}<span> · {p.pronouns}</span>{/if}</p>
    {#if cs}<p class="cs">{#if cs.emoji}<span class="em">{cs.emoji}</span>{/if}{cs.text}</p>{/if}
    {#if inCall}<p class="act"><span class="live"></span>En appel · {app.callName(inCall)}</p>{/if}
    {#if p.bio}<div class="sec"><h3>À propos</h3><p class="bio">{p.bio}</p></div>{/if}
    {#if mutual}<p class="mut"><Icon name="coms" size={14} /> {mutual} serveur{mutual > 1 ? 's' : ''} en commun</p>{/if}
    {#if !preview}
      <div class="acts">
        {#if me}
          <button class="btn pa" onclick={() => { app.closeProfile(); app.openSettings('profil') }}><Icon name="edit" size={16} />Modifier mon profil</button>
        {:else}
          <button class="btn pa" onclick={message} disabled={busy}><Icon name="chat" size={16} />Message</button>
          <button class="btn" onclick={call} disabled={busy}><Icon name="phone" size={16} />Appeler</button>
          {#if incoming}<button class="btn" onclick={accept} disabled={busy}><Icon name="check" size={16} />Accepter en ami</button>
          {:else if !isFriend && !blocked}<button class="btn" onclick={addFriend} disabled={busy || pending}><Icon name="plus" size={16} />{pending ? 'Demande envoyée' : 'Ajouter en ami'}</button>{/if}
        {/if}
      </div>
      {#if !me}
        <div class="more">
          {#if isFriend}<button onclick={unfriend} disabled={busy}>Retirer l'ami</button>{/if}
          {#if blocked}<button onclick={() => act(async () => { await app.unblock(p.id); app.toast('Débloqué') })} disabled={busy}>Débloquer</button>
          {:else}<button class="dg" onclick={block} disabled={busy}>Bloquer</button>{/if}
        </div>
      {/if}
      {#if app.prefs.devMode}<button class="cid" onclick={() => navigator.clipboard?.writeText(p.id).then(() => app.toast('Identifiant copié'))}>ID : {p.id}</button>{/if}
    {/if}
  </div>
</article>

<style>
  .pcard{position:relative;width:100%;background:var(--surface);border:1px solid color-mix(in srgb,var(--pa) 55%,var(--border));border-radius:calc(var(--radius) + 2px);overflow:hidden;box-shadow:0 0 0 1px color-mix(in srgb,var(--pa) 18%,transparent) inset}
  .bnr{position:relative;height:118px;overflow:hidden}
  .bnr img{width:100%;height:100%;object-fit:cover;display:block}
  .head{position:relative;z-index:2;display:flex;align-items:flex-end;justify-content:space-between;gap:10px;padding:0 16px;margin-top:-48px}
  .avw{display:inline-flex;animation:pop calc(.55s*var(--spd)) var(--ease) backwards}
  .stb{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;background:var(--surface2);font-size:12px;font-weight:600;margin-bottom:6px}
  .stb i{width:9px;height:9px;border-radius:50%}
  .body{position:relative;z-index:2;padding:10px 16px 16px;display:flex;flex-direction:column;gap:4px}
  h2{margin:0;font:700 22px 'Space Grotesk',sans-serif;overflow-wrap:anywhere}
  .un{margin:0;font-size:13px;color:var(--muted)}
  .cs{margin:6px 0 0;font-size:14px;display:flex;gap:6px;align-items:center;overflow-wrap:anywhere}
  .em{font-size:18px;line-height:1}
  .act{margin:6px 0 0;display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ok);font-weight:600}
  .sec{margin-top:10px;padding:10px 12px;border-radius:12px;background:var(--bg)}
  h3{margin:0 0 4px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
  .bio{margin:0;font-size:14px;line-height:1.5;white-space:pre-line;overflow-wrap:anywhere}
  .mut{margin:8px 0 0;font-size:13px;color:var(--muted);display:flex;align-items:center;gap:6px}
  .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
  .acts .btn{flex:1 1 auto;display:inline-flex;align-items:center;justify-content:center;gap:6px;background:var(--surface2);color:var(--text);height:40px;padding:0 12px}
  .acts .btn.pa{background:var(--pa);color:var(--on-pa)}
  .more{display:flex;gap:4px;justify-content:flex-end;margin-top:6px}
  .more button{border:0;background:none;color:var(--muted);font:600 12px Inter,sans-serif;cursor:pointer;padding:4px 8px;border-radius:8px}
  .more button:hover{background:var(--surface2);color:var(--text)}
  .more .dg:hover{color:var(--danger)}
  .cid{margin-top:8px;border:0;background:none;color:var(--muted);font:11px 'JetBrains Mono',monospace;cursor:copy;text-align:left;padding:0}
  @keyframes pop{from{transform:scale(.6) rotate(-8deg);opacity:0}to{transform:none;opacity:1}}
</style>
