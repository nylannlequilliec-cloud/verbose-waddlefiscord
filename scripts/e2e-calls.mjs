// Test bout à bout du journal des appels (« Derniers appels ») : appel ouvert au premier arrivé,
// participants ajoutés, fermé quand le dernier part, appel manqué, visibilité limitée aux membres.
// Usage : node scripts/e2e-calls.mjs [http://localhost:8080] [code-invitation]  (LiveKit configuré sur le serveur)
const BASE = process.argv[2] ?? 'http://localhost:8080'
const INVITE = process.argv[3] ?? 'fiscord-dev'
const rnd = Math.random().toString(36).slice(2, 7)
const assert = (c, m) => { if (!c) { console.error('ÉCHEC :', m); process.exit(1) } else console.log('ok :', m) }
async function call(method, path, body, token) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const reg = async (u, d) => (await call('POST', '/api/register', { username: u + rnd, display_name: d, password: 'motdepasse1', invite: INVITE })).body
const friends = async (x, y) => { await call('POST', '/api/friends', { username: y.user.username }, x.token); await call('POST', `/api/friends/${x.user.id}/accept`, null, y.token) }
const calls = async (t) => (await call('GET', '/api/calls', null, t)).body

const a = await reg('cla', 'Ana'), b = await reg('clb', 'Bob'), c = await reg('clc', 'Cyd')
assert(a?.token && b?.token && c?.token, '3 comptes créés')
await friends(a, b); await friends(a, c)
const dm = (await call('POST', '/api/conversations', { member_ids: [b.user.id] }, a.token)).body
assert(Array.isArray(await calls(a.token)) && (await calls(a.token)).length === 0, 'aucun appel au départ')

// Ana appelle Bob, Bob décroche, puis tout le monde raccroche
assert((await call('POST', '/api/voice/join', { room_id: dm.id }, a.token)).status === 200, 'Ana lance un appel')
let la = await calls(a.token)
assert(la.length === 1 && la[0].conversation_id === dm.id && la[0].started_by === a.user.id && la[0].ended_at === null, 'appel ouvert, lancé par Ana')
await call('POST', '/api/voice/join', { room_id: dm.id, ring: false }, b.token)
la = await calls(a.token)
assert(la.length === 1 && la[0].participants.length === 2, 'Bob ajouté aux participants (toujours un seul appel)')
await call('POST', '/api/voice/leave', null, a.token)
assert((await calls(b.token))[0].ended_at === null, 'Ana partie : l\'appel continue avec Bob')
await call('POST', '/api/voice/leave', null, b.token)
const lb = await calls(b.token)
assert(lb.length === 1 && lb[0].ended_at !== null, 'Bob parti : appel fermé')

// Appel sans réponse : manqué pour Bob
await call('POST', '/api/voice/join', { room_id: dm.id }, a.token)
await call('POST', '/api/voice/leave', null, a.token)
const lb2 = await calls(b.token)
assert(lb2.length === 2 && lb2[0].ended_at && !lb2[0].participants.includes(b.user.id) && lb2[0].started_by === a.user.id, 'appel manqué visible chez Bob')

// Cyd ne voit pas les appels d'Ana et Bob
assert((await calls(c.token)).length === 0, 'Cyd ne voit pas les appels des autres')
// Salon vocal de serveur : pas dans le journal
const g = (await call('POST', '/api/guilds', { name: 'Appels' }, a.token)).body
const vocal = g.channels.find((x) => x.kind === 'voice')
await call('POST', '/api/voice/join', { room_id: vocal.id }, a.token)
await call('POST', '/api/voice/leave', null, a.token)
assert((await calls(a.token)).length === 2, 'les salons vocaux de serveur ne sont pas dans les derniers appels')
assert((await call('GET', '/api/calls', null, null)).status === 401, 'sans connexion : 401')
console.log('Journal des appels : TOUT OK')
