// Test bout à bout du lot 3 : blocages, rôles et permissions, salons privés / lecture seule,
// catégories, mode lent, limite de places, surnoms, exclusion temporaire, micro coupé,
// déconnexion du vocal, journal d'audit, emojis du serveur, épingles.
// Usage : node scripts/e2e-lot3.mjs [http://localhost:8080] [code-invitation]  (appels : LiveKit configuré sur le serveur)
const BASE = process.argv[2] ?? 'http://localhost:8080'
const INVITE = process.argv[3] ?? 'fiscord-dev'
const rnd = Math.random().toString(36).slice(2, 7)
const assert = (c, m) => { if (!c) { console.error('ÉCHEC :', m); process.exit(1) } else console.log('ok :', m) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function call(method, path, body, token) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const reg = async (u, d) => (await call('POST', '/api/register', { username: u + rnd, display_name: d, password: 'motdepasse1', invite: INVITE })).body
const post = (conv, content, t) => call('POST', `/api/conversations/${conv}/messages`, { content }, t)
const guild = async (gid, t) => (await call('GET', '/api/guilds', null, t)).body.find((g) => g.id === gid)
const P = { VIEW: 1, SEND: 2, MANAGE_MESSAGES: 4, ATTACH: 8, REACT: 16, CONNECT: 64, SPEAK: 128, MUTE: 512, MOVE: 1024, INVITE: 2048, MANAGE_CHANNELS: 4096, MANAGE_ROLES: 8192, KICK: 32768, MODERATE: 131072, NICKS: 262144, AUDIT: 1 << 20, EMOJIS: 1 << 21 }

const a = await reg('ana', 'Ana'), b = await reg('bob', 'Bob'), c = await reg('cyd', 'Cyd'), d = await reg('dan', 'Dan')
assert(a?.token && b?.token && c?.token && d?.token, '4 comptes créés')

// ---------------------------------------------------------------- blocages
await call('POST', '/api/friends', { username: 'bob' + rnd }, a.token)
await call('POST', `/api/friends/${a.user.id}/accept`, null, b.token)
const dm = (await call('POST', '/api/conversations', { member_ids: [b.user.id] }, a.token)).body
assert((await post(dm.id, 'salut', a.token)).status === 200, 'MP avant blocage')
assert((await call('PUT', `/api/blocks/${a.user.id}`, null, b.token)).status === 200, 'Bob bloque Ana')
const fb = (await call('GET', '/api/friends', null, b.token)).body
assert(fb.blocked.length === 1 && fb.blocked[0].id === a.user.id && fb.friends.length === 0, 'Bob : Ana dans « Bloqués », plus amis')
assert((await post(dm.id, 'tu es là ?', a.token)).status === 403, 'Ana ne peut plus écrire à Bob')
assert((await post(dm.id, 'non', b.token)).status === 403, 'Bob non plus tant qu\'il bloque')
assert((await call('POST', '/api/friends', { username: 'bob' + rnd }, a.token)).status === 400, 'Ana ne peut plus demander Bob en ami')
const voiceDm = await call('POST', '/api/voice/join', { room_id: dm.id }, a.token)
assert(voiceDm.status === 403 || /pas encore activés/.test(voiceDm.body?.error ?? ''), 'pas d\'appel avec quelqu\'un qui nous a bloqué')
assert((await call('GET', '/api/users/search?q=ana' + rnd, null, b.token)).body[0]?.relation === 'blocked', 'recherche : relation « blocked »')
assert((await call('DELETE', `/api/blocks/${a.user.id}`, null, b.token)).status === 200, 'Bob débloque Ana')
assert((await call('POST', '/api/friends', { username: 'bob' + rnd }, a.token)).status === 200, 'Ana peut redemander Bob en ami')
await call('POST', `/api/friends/${a.user.id}/accept`, null, b.token)
assert((await post(dm.id, 're', a.token)).status === 200, 'MP de nouveau possible')

// ---------------------------------------------------------------- serveur, rôles
const g = (await call('POST', '/api/guilds', { name: 'Lot 3' }, a.token)).body
const inv = (await call('POST', `/api/guilds/${g.id}/invites`, { max_age_secs: null }, a.token)).body
for (const t of [b, c, d]) await call('POST', `/api/invites/${inv.code}`, null, t.token)
const general = g.channels.find((x) => x.kind === 'text'), vocal = g.channels.find((x) => x.kind === 'voice')
const catVoice = g.channels.find((x) => x.kind === 'category' && x.name === 'Salons vocaux')
const catText = g.channels.find((x) => x.kind === 'category' && x.name === 'Salons textuels')
assert(g.roles.length === 0 && g.my_perms > 0 && g.everyone_perms === 526843, 'serveur : droits par défaut de @everyone')

assert((await call('POST', `/api/guilds/${g.id}/roles`, { name: 'Modos' }, b.token)).status === 403, 'un membre ne crée pas de rôle')
const modoPerms = P.MANAGE_MESSAGES | P.KICK | P.MODERATE | P.NICKS | P.MUTE | P.MOVE
const modos = (await call('POST', `/api/guilds/${g.id}/roles`, { name: '@Modos', color: '#FF6B4A', perms: modoPerms, hoist: true }, a.token)).body
assert(modos?.name === 'Modos' && modos.color === '#ff6b4a' && modos.position === 1 && modos.hoist, 'rôle « Modos » créé (couleur, affiché à part)')
assert((await call('PATCH', `/api/guilds/${g.id}/members/${b.user.id}`, { roles: [modos.id] }, a.token)).status === 204, 'Bob reçoit le rôle Modos')
const gb = await guild(g.id, b.token)
assert(gb.my_roles.includes(modos.id) && (gb.my_perms & P.KICK) && gb.my_rank === 1, 'Bob : droits et rang du rôle')
const mem = (await call('GET', `/api/guilds/${g.id}/members`, null, c.token)).body
assert(mem.find((m) => m.user.id === b.user.id)?.roles.includes(modos.id), 'liste des membres : rôles')
assert((await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { roles: [modos.id] }, b.token)).status === 403, 'sans « Gérer les rôles », Bob ne donne pas de rôle')
assert((await call('DELETE', `/api/guilds/${g.id}/members/${b.user.id}`, null, c.token)).status === 403, 'Cyd ne peut pas expulser Bob')

// Hiérarchie : un rôle « Haut » placé au-dessus de Modos protège Cyd de Bob.
const haut = (await call('POST', `/api/guilds/${g.id}/roles`, { name: 'Haut' }, a.token)).body
await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { roles: [haut.id] }, a.token)
assert((await call('PUT', `/api/guilds/${g.id}/roles/order`, { ids: [modos.id, haut.id] }, b.token)).status === 403, 'Bob ne réordonne pas les rôles')
assert((await call('PUT', `/api/guilds/${g.id}/roles/order`, { ids: [modos.id, haut.id] }, a.token)).status === 204, 'Ana place « Haut » au-dessus de Modos')
assert((await call('DELETE', `/api/guilds/${g.id}/members/${c.user.id}`, null, b.token)).status === 403, 'Bob ne peut pas expulser plus haut que lui')
await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { roles: [] }, a.token)

// ---------------------------------------------------------------- salon privé, lecture seule, catégories
const staff = (await call('POST', `/api/guilds/${g.id}/channels`, { name: 'Staff', kind: 'text', parent_id: catText.id }, a.token)).body
assert(staff?.parent_id === catText.id, 'salon créé dans une catégorie')
assert((await call('PUT', `/api/channels/${staff.id}/overwrites/${g.id}`, { kind: 'role', allow: 0, deny: P.VIEW }, a.token)).status === 204, '#staff : @everyone ne voit pas')
await call('PUT', `/api/channels/${staff.id}/overwrites/${modos.id}`, { kind: 'role', allow: P.VIEW, deny: 0 }, a.token)
assert(!(await guild(g.id, c.token)).channels.some((x) => x.id === staff.id), 'Cyd ne voit pas #staff')
assert((await call('GET', `/api/conversations/${staff.conversation_id}/messages`, null, c.token)).status === 403, 'Cyd ne lit pas #staff')
assert((await guild(g.id, b.token)).channels.some((x) => x.id === staff.id), 'Bob (Modos) voit #staff')
assert((await post(staff.conversation_id, 'réunion', b.token)).status === 200, 'Bob écrit dans #staff')
assert((await guild(g.id, a.token)).channels.find((x) => x.id === staff.id).overwrites.length === 2, 'Ana voit les droits du salon')

await call('PUT', `/api/channels/${general.id}/overwrites/${g.id}`, { kind: 'role', allow: 0, deny: P.SEND }, a.token)
const ro = await post(general.conversation_id, 'coucou', c.token)
assert(ro.status === 403 && /lecture seule/.test(ro.body.error), '#général en lecture seule pour Cyd')
assert((await guild(g.id, c.token)).channels.find((x) => x.id === general.id).perms & P.VIEW, 'Cyd voit encore #général')
assert((await post(general.conversation_id, 'annonce', a.token)).status === 200, 'la propriétaire écrit quand même')
await call('DELETE', `/api/channels/${general.id}/overwrites/${g.id}`, null, a.token)

// Catégorie privée : ses salons héritent.
await call('PUT', `/api/channels/${catVoice.id}/overwrites/${g.id}`, { kind: 'role', allow: 0, deny: P.VIEW }, a.token)
assert(!(await guild(g.id, d.token)).channels.some((x) => x.id === vocal.id || x.id === catVoice.id), 'catégorie privée : Dan ne voit ni la catégorie ni son vocal')
await call('DELETE', `/api/channels/${catVoice.id}/overwrites/${g.id}`, null, a.token)
assert((await guild(g.id, d.token)).channels.some((x) => x.id === vocal.id), 'droits retirés : Dan revoit le vocal')

// Réordonner / déplacer
assert((await call('PUT', `/api/guilds/${g.id}/channels/order`, [{ id: staff.id, position: 9, parent_id: null }], a.token)).status === 204, 'salon déplacé hors catégorie')
assert((await guild(g.id, a.token)).channels.find((x) => x.id === staff.id).parent_id === null, 'nouvelle place enregistrée')

// ---------------------------------------------------------------- mode lent
await call('PATCH', `/api/channels/${general.id}`, { slowmode_secs: 30 }, a.token)
assert((await post(general.conversation_id, 'un', c.token)).status === 200, 'mode lent : 1er message ok')
const slow = await post(general.conversation_id, 'deux', c.token)
assert(slow.status === 400 && /mode lent/.test(slow.body.error), 'mode lent : 2e message refusé')
assert((await post(general.conversation_id, 'm1', b.token)).status === 200 && (await post(general.conversation_id, 'm2', b.token)).status === 200, 'les modos ne sont pas ralentis')
await call('PATCH', `/api/channels/${general.id}`, { slowmode_secs: 0 }, a.token)

// ---------------------------------------------------------------- surnoms
assert((await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { nick: '  Cyd  la  star ' }, c.token)).status === 204, 'Cyd se donne un surnom')
let ms = (await call('GET', `/api/guilds/${g.id}/members`, null, a.token)).body
assert(ms.find((m) => m.user.id === c.user.id).nick === 'Cyd la star', 'surnom visible dans les membres')
assert((await call('PATCH', `/api/guilds/${g.id}/members/${b.user.id}`, { nick: 'x' }, c.token)).status === 403, 'Cyd ne renomme pas Bob')
assert((await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { nick: null }, b.token)).status === 204, 'un modo retire le surnom de Cyd')

// ---------------------------------------------------------------- exclusion temporaire
assert((await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { timeout_secs: 120 }, b.token)).status === 204, 'Bob exclut Cyd 2 minutes')
const to = await post(general.conversation_id, 'je parle', c.token)
assert(to.status === 403 && /exclu/.test(to.body.error), 'exclu : ne peut plus écrire')
const anyMsg = (await call('GET', `/api/conversations/${general.conversation_id}/messages`, null, c.token))
assert(anyMsg.status === 200, 'exclu : peut encore lire')
assert((await call('PUT', `/api/messages/${anyMsg.body.at(-1).id}/reactions/${encodeURIComponent('👍')}`, null, c.token)).status === 403, 'exclu : ne peut pas réagir')
const toVoice = await call('POST', '/api/voice/join', { room_id: vocal.id }, c.token)
const lk = toVoice.status !== 400
assert(!lk || toVoice.status === 403, 'exclu : ne peut pas rejoindre le vocal')
assert((await guild(g.id, c.token)).timeout_until, 'exclu : la date de fin est visible')
assert((await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { timeout_secs: null }, b.token)).status === 204, 'exclusion levée')
assert((await post(general.conversation_id, 'de retour', c.token)).status === 200, 'Cyd peut réécrire')

// ---------------------------------------------------------------- vocal : places, micro coupé, déconnexion
if (lk) {
  await call('PATCH', `/api/channels/${vocal.id}`, { user_limit: 1 }, a.token)
  assert((await call('POST', '/api/voice/join', { room_id: vocal.id }, c.token)).status === 200, 'Cyd entre dans le vocal (1 place)')
  const full = await call('POST', '/api/voice/join', { room_id: vocal.id }, d.token)
  assert(full.status === 403 && /plein/.test(full.body.error), 'salon plein pour Dan')
  assert((await call('POST', '/api/voice/join', { room_id: vocal.id }, b.token)).status === 200, 'un modo (déplacer des membres) entre quand même')
  await call('POST', '/api/voice/leave', {}, b.token)
  await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { mute: true }, b.token)
  ms = (await call('GET', `/api/guilds/${g.id}/members`, null, a.token)).body
  assert(ms.find((m) => m.user.id === c.user.id).voice_muted, 'micro de Cyd coupé par un modo')
  const tok = (await call('POST', '/api/voice/join', { room_id: vocal.id }, c.token)).body.token
  const claims = JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString())
  assert(!claims.video.canPublishSources.includes('microphone') && claims.video.canPublishSources.includes('screen_share'), 'jeton LiveKit sans micro (partage d\'écran gardé)')
  await call('PATCH', `/api/guilds/${g.id}/members/${c.user.id}`, { mute: false }, b.token)
  assert((await call('POST', `/api/guilds/${g.id}/members/${c.user.id}/disconnect`, null, b.token)).status === 204, 'Bob sort Cyd du vocal')
  const vs = (await call('GET', '/api/voice/states', null, a.token)).body
  assert(!vs.some((v) => v.room_id === vocal.id && v.user_ids.includes(c.user.id)), 'Cyd n\'est plus dans le vocal')
  await call('PATCH', `/api/channels/${vocal.id}`, { user_limit: 0 }, a.token)
} else console.log('(LiveKit absent : vocal non testé)')

// ---------------------------------------------------------------- @everyone : droits du serveur
await call('PATCH', `/api/guilds/${g.id}`, { everyone_perms: 526843 & ~P.INVITE }, a.token)
assert((await call('POST', `/api/guilds/${g.id}/invites`, {}, d.token)).status === 403, '@everyone sans « Créer une invitation »')
assert((await call('PATCH', `/api/guilds/${g.id}`, { everyone_perms: 526843 | P.MANAGE_ROLES }, b.token)).status === 403, 'Bob ne change pas les droits de @everyone')

// ---------------------------------------------------------------- emojis
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const up = await (await fetch(BASE + '/api/uploads', { method: 'POST', headers: { Authorization: 'Bearer ' + a.token, 'Content-Type': 'image/png', 'X-Filename': 'pog.png' }, body: png })).json()
const emo = await call('POST', `/api/guilds/${g.id}/emojis`, { name: ':pog:', upload_id: up.id }, a.token)
assert(emo.status === 200 && emo.body.name === 'pog' && emo.body.url.startsWith('/files/'), 'emoji :pog: ajouté')
assert((await guild(g.id, d.token)).emojis.some((e) => e.id === emo.body.id), 'les membres voient l\'emoji')
assert((await call('POST', `/api/guilds/${g.id}/emojis`, { name: 'pog', upload_id: up.id }, b.token)).status === 403, 'sans droit, pas d\'emoji')
const target = (await post(general.conversation_id, 'réagis', a.token)).body
const rx = await call('PUT', `/api/messages/${target.id}/reactions/${encodeURIComponent(`<:pog:${emo.body.id}>`)}`, null, d.token)
assert(rx.status === 200 && rx.body.reactions[0].emoji === `<:pog:${emo.body.id}>`, 'réaction avec un emoji du serveur')
assert((await call('GET', '/api/emojis', null, d.token)).body.length === 1, '/api/emojis : emojis de mes serveurs')

// ---------------------------------------------------------------- épingles
assert((await call('PUT', `/api/messages/${target.id}/pin`, null, d.token)).status === 403, 'Dan ne peut pas épingler dans un salon')
const pinned = await call('PUT', `/api/messages/${target.id}/pin`, null, b.token)
assert(pinned.status === 200 && pinned.body.pinned, 'un modo épingle un message')
const pins = (await call('GET', `/api/conversations/${general.conversation_id}/pins`, null, d.token)).body
assert(pins.length === 1 && pins[0].id === target.id, 'liste des messages épinglés')
const dmMsg = (await post(dm.id, 'à épingler', a.token)).body
assert((await call('PUT', `/api/messages/${dmMsg.id}/pin`, null, b.token)).body?.pinned, 'en MP, tout le monde peut épingler')
assert((await call('DELETE', `/api/messages/${target.id}/pin`, null, b.token)).body?.pinned === false, 'désépinglé')

// ---------------------------------------------------------------- journal d'audit
assert((await call('GET', `/api/guilds/${g.id}/audit-log`, null, c.token)).status === 403, 'journal d\'audit réservé')
const log = (await call('GET', `/api/guilds/${g.id}/audit-log`, null, a.token)).body
const acts = new Set(log.map((e) => e.action))
for (const x of ['role_create', 'member_roles', 'channel_create', 'channel_perms', 'member_timeout', 'member_nick', 'emoji_create', 'message_pin', 'guild_update', 'role_order']) assert(acts.has(x), `journal : ${x}`)
assert(log.find((e) => e.action === 'member_timeout').actor_id === b.user.id, 'journal : bon auteur')

// ---------------------------------------------------------------- suppression de rôle / catégorie
assert((await call('DELETE', `/api/roles/${modos.id}`, null, a.token)).status === 204, 'rôle supprimé')
assert(!(await guild(g.id, b.token)).channels.some((x) => x.id === staff.id), 'sans le rôle, Bob ne voit plus #staff')
assert((await call('DELETE', `/api/channels/${catText.id}`, null, a.token)).status === 204, 'catégorie supprimée')
assert((await guild(g.id, a.token)).channels.find((x) => x.id === general.id).parent_id === null, 'ses salons restent, sans catégorie')

console.log('\nLot 3 : tous les tests passent.')
