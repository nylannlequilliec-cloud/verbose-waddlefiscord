// Test bout à bout : deux comptes, une discussion directe, un message reçu en temps réel.
// Usage : node scripts/e2e.mjs [http://localhost:8080] [code-invitation]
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

const bad = await call('POST', '/api/register', { username: 'x' + rnd, password: 'motdepasse1', invite: 'faux' })
assert(bad.status === 403, 'mauvais code d\'invitation refusé')

const a = (await call('POST', '/api/register', { username: 'lea' + rnd, display_name: 'Léa', password: 'motdepasse1', invite: INVITE })).body
const b = (await call('POST', '/api/register', { username: 'hugo' + rnd, display_name: 'Hugo', password: 'motdepasse2', invite: INVITE })).body
assert(a?.token && b?.token, 'deux comptes créés')

const wrong = await call('POST', '/api/login', { username: 'lea' + rnd, password: 'nope' })
assert(wrong.status === 401, 'mauvais mot de passe refusé')
const login = await call('POST', '/api/login', { username: 'LEA' + rnd, password: 'motdepasse1' })
assert(login.status === 200, 'connexion (pseudo insensible à la casse)')

const convsA = (await call('GET', '/api/conversations', null, a.token)).body
assert(convsA.some((c) => c.name === 'Général'), 'groupe « Général » rejoint automatiquement')

// Hugo ouvre le gateway
const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws?token=' + b.token)
const events = []
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
ws.onmessage = (m) => events.push(JSON.parse(m.data))
await new Promise((r) => setTimeout(r, 200))
assert(events[0]?.type === 'hello' && events[0].user.id === b.user.id, 'gateway : hello reçu')

const dm = (await call('POST', '/api/conversations', { member_ids: [b.user.id] }, a.token)).body
assert(dm && !dm.is_group && dm.members.length === 2, 'discussion directe créée')
const dm2 = (await call('POST', '/api/conversations', { member_ids: [b.user.id] }, a.token)).body
assert(dm2.id === dm.id, 'discussion directe réutilisée, pas de doublon')

const t0 = Date.now()
const sent = (await call('POST', `/api/conversations/${dm.id}/messages`, { content: '  Salut Hugo !  ' }, a.token)).body
assert(sent.content === 'Salut Hugo !', 'message envoyé (espaces retirés)')
await new Promise((r) => setTimeout(r, 300))
const got = events.find((e) => e.type === 'message_created' && e.message.id === sent.id)
assert(got, `Hugo reçoit le message en temps réel (${Date.now() - t0} ms max)`)

ws.send(JSON.stringify({ type: 'typing', conversation_id: dm.id }))
const empty = await call('POST', `/api/conversations/${dm.id}/messages`, { content: '   ' }, a.token)
assert(empty.status === 400, 'message vide refusé')

// Un troisième compte ne peut pas lire la discussion privée
const c = (await call('POST', '/api/register', { username: 'intrus' + rnd, password: 'motdepasse3', invite: INVITE })).body
const spy = await call('GET', `/api/conversations/${dm.id}/messages`, null, c.token)
assert(spy.status === 403, 'un intrus ne peut pas lire une discussion privée')
const spySend = await call('POST', `/api/conversations/${dm.id}/messages`, { content: 'coucou' }, c.token)
assert(spySend.status === 403, 'un intrus ne peut pas écrire dans une discussion privée')

const hist = (await call('GET', `/api/conversations/${dm.id}/messages`, null, b.token)).body
assert(hist.length === 1 && hist[0].id === sent.id, 'historique correct')

const ren = await call('PATCH', '/api/me', { display_name: 'Hugo B.' }, b.token)
assert(ren.body?.display_name === 'Hugo B.', 'pseudo affiché modifié')

const anon = await call('GET', '/api/conversations')
assert(anon.status === 401, 'sans jeton : refusé')

ws.close()
console.log('\nTous les tests passent.')
