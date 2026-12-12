// Test bout à bout du lot 5 : recherche dans les messages, inscription par lien d'invitation de serveur,
// page web /i/CODE, réinitialisation d'un mot de passe par l'admin.
// Usage : FISCORD_ADMINS=admintest5 (côté serveur) puis
//   node scripts/e2e-lot5.mjs [http://localhost:8080] [code-invitation]
const BASE = process.argv[2] ?? 'http://localhost:8080'
const INVITE = process.argv[3] ?? 'fiscord-dev'
const rnd = Math.random().toString(36).slice(2, 7)
const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
const assert = (c, m) => { if (!c) { console.error('ÉCHEC :', m); process.exit(1) } else console.log('ok :', m) }
async function call(method, path, body, token) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const reg = async (u, d, invite = INVITE) => call('POST', '/api/register', { username: u, display_name: d, password: 'motdepasse1', invite })
const friends = async (x, y) => { await call('POST', '/api/friends', { username: y.user.username }, x.token); await call('POST', `/api/friends/${x.user.id}/accept`, null, y.token) }
const send = (t, conv, content) => call('POST', `/api/conversations/${conv}/messages`, { content }, t)
const search = async (t, qs) => (await call('GET', '/api/search?' + new URLSearchParams(qs), null, t))

const a = (await reg('sra' + rnd, 'Ana')).body, b = (await reg('srb' + rnd, 'Bob')).body, c = (await reg('src' + rnd, 'Cyd')).body
assert(a?.token && b?.token && c?.token, '3 comptes créés')
await friends(a, b)
const dm = (await call('POST', '/api/conversations', { member_ids: [b.user.id] }, a.token)).body
await send(a.token, dm.id, 'Samedi on va au resto ? ' + rnd)
await send(b.token, dm.id, 'Grosse soirée chez Léa ' + rnd)
await send(b.token, dm.id, 'regarde https://example.com ' + rnd)

// --- recherche
let r = await search(a.token, { q: 'resto samedi ' + rnd })
assert(r.status === 200 && r.body.messages.length === 1 && r.body.messages[0].content.startsWith('Samedi'), 'mots dans le désordre trouvés')
r = await search(a.token, { q: 'SOIREE ' + rnd })
assert(r.body.messages.length === 1 && r.body.messages[0].author_id === b.user.id, 'sans accent ni majuscule : « SOIREE » trouve « soirée »')
r = await search(a.token, { q: rnd, has: 'link' })
assert(r.body.messages.length === 1 && r.body.messages[0].content.includes('https://'), 'filtre « avec lien »')
r = await search(a.token, { q: rnd, author: b.user.id })
assert(r.body.messages.length === 2, 'filtre par auteur')
r = await search(a.token, { q: rnd, conv: dm.id, limit: 2 })
assert(r.body.messages.length === 2 && r.body.messages[0].content.includes('example.com'), 'limite à une discussion, du plus récent au plus ancien')
r = await search(c.token, { q: rnd })
assert(r.status === 200 && r.body.messages.length === 0, 'Cyd ne trouve rien dans une discussion où il n\'est pas')
r = await search(a.token, { q: '100%_' })
assert(r.status === 200, '% et _ ne cassent pas la recherche')

// --- inscription par lien d'invitation de serveur
const g = (await call('POST', '/api/guilds', { name: 'Lot5 ' + rnd }, a.token)).body
const inv = (await call('POST', `/api/guilds/${g.id}/invites`, { max_uses: 5 }, a.token)).body
assert(inv?.code, 'invitation de serveur créée')
const page = await fetch(`${BASE}/i/${inv.code}`, { headers: { 'X-Forwarded-For': ip } })
const html = await page.text()
assert(page.status === 200 && html.includes('Lot5 ' + rnd) && html.includes('/i/' + inv.code), 'page /i/CODE : nom du serveur et lien à coller')
const bad = await fetch(`${BASE}/i/NOPE${rnd}`, { headers: { 'X-Forwarded-For': ip } })
assert(bad.status === 404, 'page /i/ d\'un code inconnu : 404')
const d = await reg('srd' + rnd, 'Dan', `https://fiscord.example.com/i/${inv.code}`)
assert(d.status === 200 && d.body?.token, 'inscription avec le lien d\'invitation du serveur')
const dg = (await call('GET', '/api/guilds', null, d.body.token)).body
assert(dg.some((x) => x.id === g.id), 'le nouveau compte est déjà dans le serveur')
const e = await reg('sre' + rnd, 'Eve', 'PASBON' + rnd)
assert(e.status === 403, 'mauvais code : refusé')
const f = await reg('srf' + rnd, 'Fox', ' ' + INVITE.toUpperCase() + ' ')
assert(f.status === 200, 'le code de l\'appli marche toujours (espaces et majuscules ignorés)')

// --- admin
let adm = await call('POST', '/api/login', { username: 'admintest5', password: 'motdepasse1' })
if (adm.status !== 200) adm = await reg('admintest5', 'Admin')
assert(adm.status === 200, 'compte admin prêt')
const me = await call('GET', '/api/admin/me', null, adm.body.token)
assert(me.body?.admin === true && typeof me.body.invite_code === 'string', 'admin reconnu (FISCORD_ADMINS) et voit le code de l\'appli')
const notMe = await call('GET', '/api/admin/me', null, b.token)
assert(notMe.body?.admin === false && notMe.body.invite_code === null, 'un autre compte n\'est pas admin et ne voit pas le code')
assert((await call('POST', '/api/admin/reset-password', { username: a.user.username }, b.token)).status === 403, 'non-admin : réinitialisation refusée')
const rs = await call('POST', '/api/admin/reset-password', { username: '@' + a.user.username }, adm.body.token)
assert(rs.status === 200 && /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/.test(rs.body.password), 'admin : nouveau mot de passe donné')
assert((await call('GET', '/api/me', null, a.token)).status === 401, 'les sessions d\'Ana sont fermées')
assert((await call('POST', '/api/login', { username: a.user.username, password: rs.body.password })).status === 200, 'Ana se connecte avec le nouveau mot de passe')
assert((await call('POST', '/api/admin/reset-password', { username: 'personne' + rnd }, adm.body.token)).status === 404, 'pseudo inconnu : 404')
console.log('\nTout est bon.')
