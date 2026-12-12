<script lang="ts">
  // Paramètres d'un salon ou d'une catégorie : général (nom, sujet, mode lent, places, catégorie)
  // et permissions (salon privé, lecture seule, droits par rôle ou par membre), façon Discord.
  import { app } from '../lib/store.svelte'
  import { P, PERM_GROUPS, canC, guildPerms, has } from '../lib/perms'
  import type { Overwrite } from '../lib/api'
  import { ask, layer } from '../lib/ui-helpers.svelte'
  import Icon from './Icon.svelte'

  const ctx = $derived.by(() => {
    for (const g of app.guilds) { const c = g.channels.find((x) => x.id === app.chanSettings); if (c) return { g, c } }
    return null
  })
  const g = $derived(ctx?.g)
  const c = $derived(ctx?.c)
  $effect(() => { if (app.chanSettings && !ctx) app.chanSettings = null })
  const close = () => { app.chanSettings = null }
  const mine = $derived(guildPerms(g))
  const canEdit = $derived(!!c && canC(g, c, P.MANAGE_CHANNELS))
  const canPerms = $derived(!!c && has(mine, P.MANAGE_ROLES))
  type Sec = 'general' | 'perms'
  let sec = $state<Sec>('general')
  $effect(() => { if (!canEdit && canPerms) sec = 'perms' })
  let busy = $state(false)
  async function act(f: () => Promise<unknown>, ok = '') {
    if (busy) return false
    busy = true
    try { await f(); if (ok) app.toast(ok); return true } catch (x) { app.toast((x as Error).message); return false } finally { busy = false }
  }
  const kindName = $derived(c?.kind === 'category' ? 'la catégorie' : c?.kind === 'voice' ? 'le salon vocal' : 'le salon')

  // ---------- général
  let name = $state('')
  let topic = $state('')
  let slow = $state(0)
  let limit = $state(0)
  let parent = $state<string>('')
  $effect(() => { if (c) { name = c.name; topic = c.topic; slow = c.slowmode_secs ?? 0; limit = c.user_limit ?? 0; parent = c.parent_id ?? '' } })
  const cats = $derived(g?.channels.filter((x) => x.kind === 'category').sort((a, b) => a.position - b.position) ?? [])
  const dirty = $derived(!!c && (name.trim() !== c.name || topic.trim() !== c.topic || slow !== (c.slowmode_secs ?? 0) || limit !== (c.user_limit ?? 0) || parent !== (c.parent_id ?? '')))
  const SLOW: [number, string][] = [[0, 'Désactivé'], [5, '5 s'], [10, '10 s'], [15, '15 s'], [30, '30 s'], [60, '1 min'], [120, '2 min'], [300, '5 min'], [600, '10 min'], [900, '15 min'], [1800, '30 min'], [3600, '1 h'], [7200, '2 h'], [21600, '6 h']]
  function save(e: Event) {
    e.preventDefault()
    if (!c || !dirty) return
    const patch: Record<string, unknown> = {}
    if (name.trim() !== c.name) patch.name = name.trim()
    if (topic.trim() !== c.topic) patch.topic = topic.trim()
    if (slow !== (c.slowmode_secs ?? 0)) patch.slowmode_secs = slow
    if (limit !== (c.user_limit ?? 0)) patch.user_limit = limit
    if (parent !== (c.parent_id ?? '')) patch.parent_id = parent || null
    act(() => app.editChannel(c.id, patch), 'Enregistré')
  }
  async function del() {
    if (!c) return
    const cc = c
    const txt = cc.kind === 'category' ? 'Les salons qu\'elle contient restent, sans catégorie.' : cc.kind === 'voice' ? 'Les personnes dedans seront déconnectées.' : 'Tous ses messages seront perdus.'
    if (!(await ask({ title: `Supprimer ${cc.kind === 'category' ? 'la catégorie' : '#'}${cc.name} ?`, text: txt, ok: 'Supprimer', danger: true }))) return
    if (await act(() => app.deleteChannel(cc.id), 'Supprimé')) close()
  }

  // ---------- permissions
  /** Cible choisie : id (= id du serveur pour @everyone). */
  let target = $state('')
  $effect(() => { if (g && !target) target = g.id })
  const ows = $derived(c?.overwrites ?? [])
  const parentOws = $derived(g?.channels.find((x) => x.id === c?.parent_id)?.overwrites ?? [])
  const roles = $derived([...(g?.roles ?? [])].sort((a, b) => b.position - a.position))
  const members = $derived(g ? app.guildMembers[g.id] : undefined)
  $effect(() => { if (g && sec === 'perms' && !app.guildMembers[g.id]) app.loadMembers(g.id) })
  function targetName(id: string, kind?: string) {
    if (id === g?.id) return '@everyone'
    const r = roles.find((x) => x.id === id)
    if (r && kind !== 'member') return r.name
    return g ? app.nameIn(g.id, id) : id
  }
  const targets = $derived.by(() => {
    if (!g) return [] as { id: string; kind: 'role' | 'member'; name: string; color?: string | null }[]
    const list: { id: string; kind: 'role' | 'member'; name: string; color?: string | null }[] = [{ id: g.id, kind: 'role', name: '@everyone' }]
    for (const o of ows) if (o.target_id !== g.id) list.push({ id: o.target_id, kind: o.target_kind, name: targetName(o.target_id, o.target_kind), color: o.target_kind === 'role' ? roles.find((r) => r.id === o.target_id)?.color : null })
    return list
  })
  const cur = $derived(ows.find((o) => o.target_id === target))
  const curKind = $derived<'role' | 'member'>(cur?.target_kind ?? (roles.some((r) => r.id === target) || target === g?.id ? 'role' : 'member'))
  let allow = $state(0)
  let deny = $state(0)
  $effect(() => { allow = cur?.allow ?? 0; deny = cur?.deny ?? 0 })
  const pDirty = $derived(allow !== (cur?.allow ?? 0) || deny !== (cur?.deny ?? 0))
  const shownGroups = $derived(PERM_GROUPS.map((grp) => ({ ...grp, perms: grp.perms.filter((p) => p.chan && (c?.kind === 'category' || p.chan === 'all' || p.chan === c?.kind)) })).filter((grp) => grp.perms.length))
  const grantable = (bit: number) => has(mine, P.ADMIN) || (mine & bit) === bit
  function setBit(bit: number, v: -1 | 0 | 1) {
    allow &= ~bit; deny &= ~bit
    if (v === 1) allow |= bit
    if (v === -1) deny |= bit
  }
  const stateOf = (bit: number): -1 | 0 | 1 => (allow & bit ? 1 : deny & bit ? -1 : 0)
  const inherited = (bit: number): string => {
    const o = parentOws.find((x) => x.target_id === target)
    if (!o) return ''
    return o.allow & bit ? 'autorisé par la catégorie' : o.deny & bit ? 'refusé par la catégorie' : ''
  }
  function savePerms() {
    if (!c || !g) return
    const cc = c, t = target, k = curKind, a = allow, d = deny
    if (!a && !d) return act(() => app.deleteOverwrite(cc.id, t), 'Permissions remises par défaut')
    return act(() => app.putOverwrite(cc.id, t, k, a, d), 'Permissions enregistrées')
  }
  async function removeTarget(o: Overwrite) {
    if (!c) return
    const cc = c
    if (await act(() => app.deleteOverwrite(cc.id, o.target_id), 'Retiré')) target = g?.id ?? ''
  }
  let addSel = $state('')
  function addTarget() {
    if (!addSel) return
    target = addSel.slice(2)
    addSel = ''
  }
  // Raccourcis façon Discord : salon privé (@everyone ne voit pas) et lecture seule (@everyone n'écrit pas).
  const everyoneOw = $derived(ows.find((o) => o.target_id === g?.id))
  const isPrivate = $derived(!!everyoneOw && (everyoneOw.deny & P.VIEW) !== 0)
  const isReadOnly = $derived(!!everyoneOw && (everyoneOw.deny & P.SEND) !== 0)
  function quick(bit: number, on: boolean) {
    if (!c || !g) return
    const cc = c, gid = g.id
    const a = (everyoneOw?.allow ?? 0) & ~bit
    const d = on ? (everyoneOw?.deny ?? 0) | bit : (everyoneOw?.deny ?? 0) & ~bit
    const msg = bit === P.VIEW ? (on ? 'Salon privé : ajoute les rôles ou membres qui peuvent le voir' : 'Salon visible par tous') : (on ? 'Lecture seule pour @everyone' : 'Tout le monde peut écrire')
    act(() => (a || d ? app.putOverwrite(cc.id, gid, 'role', a, d) : app.deleteOverwrite(cc.id, gid)), msg)
  }
</script>

{#if g && c}
<div class="cs" role="dialog" aria-modal="true" aria-label="Paramètres de {c.name}" use:layer={{ open: true, close }}>
  <div class="shd">
    <span class="ci"><Icon name={c.kind === 'voice' ? 'speaker' : c.kind === 'category' ? 'folder' : 'hash'} size={22} /></span>
    <div style="min-width:0;flex:1"><h1>{c.name}</h1><span class="sub">{c.kind === 'category' ? 'Catégorie' : c.kind === 'voice' ? 'Salon vocal' : 'Salon textuel'} · {g.name}</span></div>
    <button class="x" onclick={close} aria-label="Fermer (Échap)" title="Fermer (Échap)"><Icon name="x" size={20} sw={2.4} /><span>ÉCHAP</span></button>
  </div>
  <nav class="tabs" aria-label="Sections">
    {#if canEdit}<button class="tb" class:on={sec === 'general'} onclick={() => (sec = 'general')}>Général</button>{/if}
    {#if canPerms}<button class="tb" class:on={sec === 'perms'} onclick={() => (sec = 'perms')}>Permissions</button>{/if}
    <span style="flex:1"></span>
    {#if canEdit}<button class="tb dg" onclick={del}>Supprimer {kindName}</button>{/if}
  </nav>
  <div class="body">
    {#key sec}
    <div class="msg wrap">
    {#if sec === 'general'}
      <form class="card flat box" onsubmit={save}>
        <label class="lb" for="cs-n">Nom</label>
        <input id="cs-n" class="field" bind:value={name} maxlength="32">
        {#if c.kind === 'text'}
          <label class="lb" for="cs-t">Sujet <span class="hint">({topic.length}/300)</span></label>
          <textarea id="cs-t" class="field ta" bind:value={topic} maxlength="300" rows="3" placeholder="Dis à tout le monde de quoi parle ce salon"></textarea>
          <span class="lb">Mode lent <span class="hint">: temps d'attente entre deux messages de la même personne</span></span>
          <div class="rowf">
            <input type="range" min="0" max={SLOW.length - 1} step="1" value={Math.max(0, SLOW.findIndex((s) => s[0] >= slow))} oninput={(e) => (slow = SLOW[+e.currentTarget.value][0])} aria-label="Mode lent" style="flex:1;min-width:200px;accent-color:var(--accent)">
            <b style="min-width:80px;text-align:right">{SLOW.find((s) => s[0] === slow)?.[1] ?? `${slow} s`}</b>
          </div>
          <span class="hint">Ceux qui peuvent gérer les messages ou les salons ne sont pas concernés.</span>
        {:else if c.kind === 'voice'}
          <span class="lb">Limite de places</span>
          <div class="rowf">
            <input type="range" min="0" max="99" step="1" bind:value={limit} aria-label="Limite de places" style="flex:1;min-width:200px;accent-color:var(--accent)">
            <b style="min-width:80px;text-align:right">{limit ? `${limit} place${limit > 1 ? 's' : ''}` : 'Illimité'}</b>
          </div>
          <span class="hint">Ceux qui peuvent déconnecter des membres entrent même si c'est plein.</span>
        {/if}
        {#if c.kind !== 'category'}
          <label class="lb" for="cs-p">Catégorie</label>
          <select id="cs-p" class="field" bind:value={parent}>
            <option value="">Sans catégorie</option>
            {#each cats as k (k.id)}<option value={k.id}>{k.name}</option>{/each}
          </select>
        {/if}
        {#if dirty}<div class="save msg"><span>Modifications non enregistrées</span><button class="btn ghost" type="button" onclick={() => { name = c.name; topic = c.topic; slow = c.slowmode_secs ?? 0; limit = c.user_limit ?? 0; parent = c.parent_id ?? '' }}>Annuler</button><button class="btn acc" type="submit" disabled={busy || !name.trim()}>Enregistrer</button></div>{/if}
      </form>

    {:else}
      <div class="card flat box">
        <h2>Raccourcis</h2>
        <label class="tg"><input type="checkbox" checked={isPrivate} disabled={busy} onchange={(e) => quick(P.VIEW, e.currentTarget.checked)}><span><b><Icon name="lock" size={14} /> {c.kind === 'category' ? 'Catégorie privée' : 'Salon privé'}</b><span class="hint">Seuls les rôles et membres que tu ajoutes ci-dessous (avec « Voir les salons ») le verront. Les admins voient tout.</span></span></label>
        {#if c.kind !== 'voice'}<label class="tg"><input type="checkbox" checked={isReadOnly} disabled={busy} onchange={(e) => quick(P.SEND, e.currentTarget.checked)}><span><b>Lecture seule</b><span class="hint">@everyone peut lire mais pas écrire (pratique pour les annonces). Autorise ensuite les rôles qui peuvent écrire.</span></span></label>{/if}
        {#if c.parent_id && parentOws.length}<p class="hint" style="padding:0 6px"><Icon name="folder" size={13} /> Les permissions de la catégorie s'appliquent aussi, sauf pour les rôles ou membres que tu règles ici.</p>{/if}
      </div>
      <div class="perm">
        <div class="card flat box tl">
          <h2>Rôles et membres</h2>
          {#each targets as t (t.id)}
            <button class="tr" class:on={target === t.id} onclick={() => (target = t.id)}>
              {#if t.kind === 'role'}<i style="background:{t.color ?? 'var(--muted)'}"></i>{:else}<Icon name="user" size={14} />{/if}<span>{t.name}</span>
            </button>
          {/each}
          {#if target && !targets.some((t) => t.id === target)}<button class="tr on"><Icon name="plus" size={14} /><span>{targetName(target)}</span></button>{/if}
          <div class="rowf" style="margin-top:6px">
            <select class="field" bind:value={addSel} onchange={addTarget} aria-label="Ajouter un rôle ou un membre" style="width:100%">
              <option value="">+ Ajouter un rôle ou un membre…</option>
              <optgroup label="Rôles">{#each roles.filter((r) => !ows.some((o) => o.target_id === r.id)) as r (r.id)}<option value={'r:' + r.id}>{r.name}</option>{/each}</optgroup>
              <optgroup label="Membres">{#each (members ?? []).filter((m) => !ows.some((o) => o.target_id === m.user.id)) as m (m.user.id)}<option value={'m:' + m.user.id}>{m.nick || m.user.display_name} (@{m.user.username})</option>{/each}</optgroup>
            </select>
          </div>
        </div>
        <div class="card flat box">
          <div class="rowf" style="justify-content:space-between">
            <h2>{targetName(target)}</h2>
            {#if cur && target !== g.id}<button class="btn ghost dgt sm" onclick={() => removeTarget(cur)} disabled={busy}><Icon name="trash" size={14} />Retirer</button>{/if}
          </div>
          <p class="hint">✕ refusé · / comme ailleurs (rôles du serveur{c.parent_id ? ', catégorie' : ''}) · ✓ autorisé. Pour un membre, son réglage passe avant ceux de ses rôles.</p>
          {#each shownGroups as grp (grp.title)}
            <h3>{grp.title}</h3>
            {#each grp.perms as p (p.bit)}
              {@const s = stateOf(p.bit)}
              <div class="pr" class:off={!grantable(p.bit)}>
                <span class="pn"><b>{p.name}</b>{#if p.hint}<span class="hint">{p.hint}</span>{/if}{#if inherited(p.bit)}<span class="hint inh">{inherited(p.bit)}</span>{/if}</span>
                <span class="tri" role="radiogroup" aria-label={p.name}>
                  <button class="no" class:on={s === -1} role="radio" aria-checked={s === -1} disabled={!grantable(p.bit) || busy} onclick={() => setBit(p.bit, -1)} aria-label="Refuser">✕</button>
                  <button class="mid" class:on={s === 0} role="radio" aria-checked={s === 0} disabled={!grantable(p.bit) || busy} onclick={() => setBit(p.bit, 0)} aria-label="Par défaut">/</button>
                  <button class="yes" class:on={s === 1} role="radio" aria-checked={s === 1} disabled={!grantable(p.bit) || busy} onclick={() => setBit(p.bit, 1)} aria-label="Autoriser">✓</button>
                </span>
              </div>
            {/each}
          {/each}
          {#if pDirty}<div class="save msg"><span>Modifications non enregistrées</span><button class="btn ghost" onclick={() => { allow = cur?.allow ?? 0; deny = cur?.deny ?? 0 }}>Annuler</button><button class="btn acc" onclick={savePerms} disabled={busy}>Enregistrer</button></div>{/if}
        </div>
      </div>
    {/if}
    </div>
    {/key}
  </div>
</div>
{/if}

<style>
  .cs{position:fixed;inset:0;z-index:30;background:var(--bg);display:flex;flex-direction:column;animation:csIn calc(.4s*var(--spd)) var(--ease)}
  @keyframes csIn{from{opacity:0;transform:scale(1.03)}}
  .shd{display:flex;align-items:center;gap:14px;padding:max(14px,env(safe-area-inset-top)) 20px 10px;max-width:1000px;width:100%;margin:0 auto}
  .shd h1{margin:0;font:700 22px 'Space Grotesk',sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sub{font-size:12px;color:var(--muted);font-weight:600}
  .ci{width:48px;height:48px;border-radius:16px;background:var(--surface2);display:grid;place-items:center;color:var(--muted);flex-shrink:0}
  .x{display:flex;flex-direction:column;align-items:center;gap:2px;border:0;background:none;color:var(--muted);cursor:pointer;font:700 10px Inter,sans-serif}
  .x :global(svg){width:38px;height:38px;padding:8px;border-radius:50%;border:2px solid var(--border);transition:transform calc(.3s*var(--spd)) var(--ease),border-color .2s}
  .x:hover :global(svg){transform:rotate(90deg);border-color:var(--text)}
  .tabs{display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;padding:4px;margin:0 auto 10px;max-width:1000px;width:calc(100% - 40px);background:var(--surface);border:1px solid var(--border);border-radius:16px;flex-shrink:0}
  .tb{flex-shrink:0;height:38px;padding:0 14px;border:0;border-radius:12px;background:transparent;color:var(--muted);font:600 14px Inter,sans-serif;cursor:pointer;white-space:nowrap}
  .tb:hover{color:var(--text);background:var(--surface2)}
  .tb.on{background:var(--accent);color:var(--on-accent)}
  .tb.dg{color:var(--danger)}
  .tb.dg:hover{background:var(--danger);color:#fff}
  .body{flex:1;min-height:0;overflow:auto;padding:0 20px calc(30px + env(safe-area-inset-bottom))}
  .wrap{max-width:1000px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
  .box{padding:18px;display:flex;flex-direction:column;gap:8px;min-width:0}
  h2{margin:0;font-size:16px}
  h3{margin:12px 0 2px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  p{margin:0}
  .hint{font-size:12px;color:var(--muted);font-weight:400}
  .inh{color:var(--accent)}
  .lb{font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-top:6px}
  .rowf{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
  .ta{height:auto;padding:10px 12px;resize:vertical;font:inherit;line-height:1.45}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;background:var(--surface2);color:var(--text)}
  .btn.acc{background:var(--accent);color:var(--on-accent)}
  .btn.ghost{background:transparent;color:var(--muted)}
  .btn.dgt{color:var(--danger)}
  .btn.sm{height:34px;padding:0 12px;font-size:13px}
  .save{position:sticky;bottom:0;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;margin-top:8px;border-radius:14px;background:var(--surface2);box-shadow:0 10px 30px rgba(0,0,0,.4)}
  .save span{flex:1;font-weight:600;font-size:14px}
  .tg{display:flex;align-items:flex-start;gap:12px;padding:8px 6px;border-radius:10px;cursor:pointer}
  .tg:hover{background:var(--surface2)}
  .tg input{flex-shrink:0;width:38px;height:22px;margin-top:2px;appearance:none;border-radius:999px;background:var(--field);position:relative;cursor:pointer;transition:background .25s}
  .tg input::after{content:'';position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform calc(.3s*var(--spd)) var(--ease)}
  .tg input:checked{background:#3fbf73}
  .tg input:checked::after{transform:translateX(16px)}
  .tg > span{display:flex;flex-direction:column;gap:2px}
  .tg b{display:flex;align-items:center;gap:6px;font-size:14px}
  .perm{display:grid;grid-template-columns:260px minmax(0,1fr);gap:14px;align-items:start}
  .tl{position:sticky;top:0}
  .tr{display:flex;align-items:center;gap:10px;height:38px;padding:0 10px;border:0;border-radius:10px;background:transparent;color:var(--text);font:600 14px Inter,sans-serif;cursor:pointer;text-align:left;min-width:0}
  .tr span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .tr i{width:12px;height:12px;border-radius:50%;flex-shrink:0}
  .tr:hover{background:var(--surface2)}
  .tr.on{background:var(--surface2);box-shadow:inset 3px 0 0 var(--accent)}
  .pr{display:flex;align-items:center;gap:12px;padding:8px 4px;border-top:1px solid var(--border)}
  .pr.off{opacity:.55}
  .pn{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
  .pn b{font-size:14px}
  .tri{display:flex;border-radius:10px;overflow:hidden;border:1px solid var(--border);flex-shrink:0}
  .tri button{width:36px;height:32px;border:0;background:var(--surface2);color:var(--muted);font-weight:800;cursor:pointer;transition:background .2s,color .2s}
  .tri button:disabled{cursor:not-allowed}
  .tri .no.on{background:var(--danger);color:#fff}
  .tri .mid.on{background:var(--field);color:var(--text)}
  .tri .yes.on{background:#23854f;color:#fff}
  @media (max-width:760px){ .perm{grid-template-columns:1fr} .tl{position:static} .shd{padding-left:14px;padding-right:14px} .body{padding:0 12px 30px} .tabs{width:calc(100% - 24px)} }
</style>
