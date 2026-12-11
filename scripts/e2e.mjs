// Test bout à bout : deux comptes, une discussion directe, un message reçu en temps réel.
// Usage : node scripts/e2e.mjs [http://localhost:8080] [code-invitation]
// Facultatif : LIVEKIT_API_KEY et LIVEKIT_API_SECRET (ceux du serveur) pour tester aussi des webhooks LiveKit signés.
import { createHash, createHmac } from 'node:crypto'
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Ouvre une WebSocket du gateway : ses événements, et une promesse résolue à sa fermeture (code, raison).
async function openWs(token) {
  const sock = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(token))
  const evs = []
  sock.onmessage = (m) => evs.push(JSON.parse(m.data))
  const closed = new Promise((res) => { sock.onclose = (e) => res({ code: e.code, reason: e.reason }) })
  await new Promise((res) => { sock.onopen = res; sock.onerror = res })
  await sleep(200)
  return { sock, events: evs, closed }
}
const closedWithin = (w, ms = 3000) => Promise.race([w.closed, sleep(ms).then(() => null)])

const bad = await call('POST', '/api/register', { username: 'x' + rnd, password: 'motdepasse1', invite: 'faux' })
assert(bad.status === 403, 'mauvais code d\'invitation refusé')

const a = (await call('POST', '/api/register', { username: 'lea' + rnd, display_name: 'Léa', password: 'motdepasse1', invite: INVITE })).body
const b = (await call('POST', '/api/register', { username: 'hugo' + rnd, display_name: 'Hugo', password: 'motdepasse2', invite: INVITE })).body
assert(a?.token && b?.token, 'deux comptes créés')

const wrong = await call('POST', '/api/login', { username: 'lea' + rnd, password: 'nope' })
assert(wrong.status === 400 && /incorrect/.test(wrong.body.error), 'mauvais mot de passe refusé')
const upper = await call('POST', '/api/register', { username: 'maj' + rnd, password: 'motdepasse9', invite: INVITE.toUpperCase() })
assert(upper.status === 200, 'code d\'invitation insensible aux majuscules')
const login = await call('POST', '/api/login', { username: 'LEA' + rnd, password: 'motdepasse1' })
assert(login.status === 200, 'connexion (pseudo insensible à la casse)')

const convsA = (await call('GET', '/api/conversations', null, a.token)).body
assert(Array.isArray(convsA) && convsA.length === 0, 'plus de groupe « Général » automatique')

// Hugo ouvre le gateway
const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws?token=' + b.token)
const events = []
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
ws.onmessage = (m) => events.push(JSON.parse(m.data))
await new Promise((r) => setTimeout(r, 200))
assert(events[0]?.type === 'hello' && events[0].user.id === b.user.id, 'gateway : hello reçu')

const notFriend = await call('POST', '/api/conversations', { member_ids: [b.user.id] }, a.token)
assert(notFriend.status === 400, 'impossible d\'écrire à quelqu\'un qui n\'est pas ami')
const found = (await call('GET', '/api/users/search?q=hugo' + rnd, null, a.token)).body
assert(found.length === 1 && found[0].relation === 'none', 'recherche par pseudo')
const req = await call('POST', '/api/friends', { username: '@HUGO' + rnd }, a.token)
assert(req.status === 200, 'demande d\'ami envoyée')
await new Promise((r) => setTimeout(r, 200))
assert(events.some((e) => e.type === 'friends_changed'), 'Hugo est prévenu de la demande en temps réel')
const fb = (await call('GET', '/api/friends', null, b.token)).body
assert(fb.incoming.length === 1 && fb.incoming[0].id === a.user.id, 'Hugo voit la demande reçue')
const acc = await call('POST', `/api/friends/${a.user.id}/accept`, null, b.token)
assert(acc.status === 200, 'demande acceptée')
const fa = (await call('GET', '/api/friends', null, a.token)).body
assert(fa.friends.length === 1 && fa.friends[0].id === b.user.id, 'Léa et Hugo sont amis')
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

const convB = (await call('GET', '/api/conversations', null, b.token)).body.find((c) => c.id === dm.id)
assert(convB.unread === 1, 'Hugo a 1 message non lu')
await call('POST', `/api/conversations/${dm.id}/read`, null, b.token)
const convB2 = (await call('GET', '/api/conversations', null, b.token)).body.find((c) => c.id === dm.id)
assert(convB2.unread === 0, 'marqué comme lu')
const zw = await call('POST', `/api/conversations/${dm.id}/messages`, { content: '\u200B\u0000 ' }, a.token)
assert(zw.status === 400, 'message invisible (espace de largeur nulle) refusé')
const pw = await call('POST', '/api/me/password', { current: 'motdepasse2', new: 'nouveaumdp2' }, b.token)
assert(pw.status === 200, 'mot de passe changé')
const relog = await call('POST', '/api/login', { username: 'hugo' + rnd, password: 'nouveaumdp2' })
assert(relog.status === 200, 'connexion avec le nouveau mot de passe')

// Sessions révoquées : la WebSocket d'un autre appareil est fermée tout de suite (code 4001).
const phone = await openWs(relog.body.token)
assert(phone.events[0]?.type === 'hello', 'un 2e appareil de Hugo ouvre le gateway')
const pw2 = await call('POST', '/api/me/password', { current: 'nouveaumdp2', new: 'nouveaumdp3' }, b.token)
assert(pw2.status === 200, 'mot de passe changé depuis le 1er appareil')
const cut = await closedWithin(phone)
assert(cut?.code === 4001 && cut.reason === 'session_revoked', `l'autre appareil est déconnecté du gateway (4001 session_revoked, reçu ${JSON.stringify(cut)})`)
assert(ws.readyState === WebSocket.OPEN, 'la WebSocket de l\'appareil qui a changé le mot de passe reste ouverte')
assert((await call('GET', '/api/me', null, relog.body.token)).status === 401, 'l\'ancienne session est refusée en REST')
const ghost = await openWs('session-inexistante')
const ghostCut = await closedWithin(ghost)
assert(ghostCut?.code === 4001, 'gateway avec une session inconnue : fermé avec 4001')
const hist = (await call('GET', `/api/conversations/${dm.id}/messages`, null, b.token)).body
assert(hist.length === 1 && hist[0].id === sent.id, 'historique correct')

const ren = await call('PATCH', '/api/me', { display_name: 'Hugo B.' }, b.token)
assert(ren.body?.display_name === 'Hugo B.', 'pseudo affiché modifié')

const anon = await call('GET', '/api/conversations')
assert(anon.status === 401, 'sans jeton : refusé')

// ---------------------------------------------------------------- serveurs (guilds)
const badName = await call('POST', '/api/guilds', { name: '   ' }, a.token)
assert(badName.status === 400, 'serveur : nom vide refusé')
const g = (await call('POST', '/api/guilds', { name: '  Les potes  ' }, a.token)).body
assert(g?.name === 'Les potes' && g.my_role === 'owner' && g.member_count === 1 && g.owner_id === a.user.id, 'serveur créé (Léa propriétaire)')
const general = g.channels.find((c) => c.kind === 'text'), vocal0 = g.channels.find((c) => c.kind === 'voice')
const cats = g.channels.filter((c) => c.kind === 'category')
assert(g.channels.length === 4 && cats.length === 2 && general?.name === 'général' && general.conversation_id && general.parent_id === cats.find((c) => c.name === 'Salons textuels')?.id
  && vocal0?.conversation_id === null && vocal0.parent_id === cats.find((c) => c.name === 'Salons vocaux')?.id, 'salons #général et vocal créés, rangés dans 2 catégories')

const inv = (await call('POST', `/api/guilds/${g.id}/invites`, {}, a.token)).body
assert(/^[A-HJ-NP-Z2-9]{8}$/.test(inv?.code ?? ''), `invitation créée (${inv?.code})`)
const age = new Date(inv.expires_at) - Date.now()
assert(age > 6.9 * 86400e3 && age < 7.1 * 86400e3 && inv.max_uses === null && inv.uses === 0, 'invitation : 7 jours par défaut, illimitée')
const forever = (await call('POST', `/api/guilds/${g.id}/invites`, { max_age_secs: null, max_uses: 5 }, a.token)).body
assert(forever.expires_at === null && forever.max_uses === 5, 'invitation sans expiration (max_age_secs: null)')
const prev = (await call('GET', `/api/invites/${inv.code.toLowerCase()}`, null, b.token)).body
assert(prev?.guild_name === 'Les potes' && prev.member_count === 1 && prev.already_member === false && prev.guild_id === g.id, 'aperçu de l\'invitation (code en minuscules)')
const nope = await call('GET', '/api/invites/ZZZZZZZZ', null, b.token)
assert(nope.status === 404 && /expirée ou invalide/.test(nope.body.error), 'invitation inconnue : 404')

events.length = 0
const joined = (await call('POST', `/api/invites/${inv.code.toLowerCase()}`, null, b.token)).body
assert(joined?.id === g.id && joined.my_role === 'member' && joined.member_count === 2, 'Hugo rejoint le serveur')
const again = (await call('POST', `/api/invites/${inv.code}`, null, b.token)).body
assert(again?.id === g.id, 'rejoindre deux fois : renvoie simplement le serveur')
const invs = (await call('GET', `/api/guilds/${g.id}/invites`, null, a.token)).body
assert(invs.find((i) => i.code === inv.code)?.uses === 1, 'invitation utilisée une seule fois')
await sleep(200)
assert(events.some((e) => e.type === 'guilds_changed' && e.guild_id === g.id), 'gateway : guilds_changed reçu')
const members = (await call('GET', `/api/guilds/${g.id}/members`, null, b.token)).body
assert(members.length === 2 && members[0].role === 'owner' && members[0].user.id === a.user.id && members[1].role === 'member', 'liste des membres (propriétaire en premier)')

const chMsg = (await call('POST', `/api/conversations/${general.conversation_id}/messages`, { content: 'Bienvenue !' }, a.token)).body
await sleep(300)
assert(events.some((e) => e.type === 'message_created' && e.message.id === chMsg.id), 'message de #général reçu en temps réel')
const gB = (await call('GET', '/api/guilds', null, b.token)).body
assert(gB.length === 1 && gB[0].channels.find((c) => c.id === general.id).unread === 1, 'salon : 1 non lu')
await call('POST', `/api/conversations/${general.conversation_id}/read`, null, b.token)
const gB2 = (await call('GET', '/api/guilds', null, b.token)).body
assert(gB2[0].channels.find((c) => c.id === general.id).unread === 0, 'salon marqué comme lu')
const convsB = (await call('GET', '/api/conversations', null, b.token)).body
assert(!convsB.some((c) => c.id === general.conversation_id), 'le salon n\'apparaît pas dans les discussions')
const renConv = await call('PATCH', `/api/conversations/${general.conversation_id}`, { name: 'x' }, b.token)
const leaveConv = await call('DELETE', `/api/conversations/${general.conversation_id}/members/me`, null, b.token)
assert(renConv.status === 400 && leaveConv.status === 400 && /salon/.test(renConv.body.error), 'routes de groupe refusées sur un salon')

const chDenied = await call('POST', `/api/guilds/${g.id}/channels`, { name: 'test', kind: 'text' }, b.token)
assert(chDenied.status === 403, 'un membre simple ne peut pas créer de salon')
assert((await call('GET', `/api/guilds/${g.id}/invites`, null, b.token)).status === 403, 'un membre simple ne voit pas les invitations')
assert((await call('PATCH', `/api/guilds/${g.id}/members/${b.user.id}`, { role: 'admin' }, a.token)).status === 204, 'Hugo promu admin')
const ch = (await call('POST', `/api/guilds/${g.id}/channels`, { name: '  Mon Salon ', kind: 'text' }, b.token)).body
assert(ch?.name === 'mon-salon' && ch.parent_id === null && ch.conversation_id, 'un admin crée un salon (nom normalisé)')
const topic = (await call('PATCH', `/api/channels/${ch.id}`, { topic: 'Le sujet' }, b.token)).body
assert(topic?.topic === 'Le sujet', 'sujet du salon modifié')
assert((await call('PATCH', `/api/guilds/${g.id}`, { name: 'Les copains' }, b.token)).body?.name === 'Les copains', 'un admin renomme le serveur')
assert((await call('DELETE', `/api/guilds/${g.id}`, null, b.token)).status === 403, 'un admin ne peut pas supprimer le serveur')

// L'intrus rejoint, voit Léa (membre commun) puis se fait expulser et bannir
const cj = (await call('POST', `/api/invites/${inv.code}`, null, c.token)).body
assert(cj?.channels?.length === 5, 'un 3e compte rejoint (3 salons + 2 catégories)')
const cUsers = (await call('GET', '/api/users', null, c.token)).body
assert(cUsers.some((u) => u.id === a.user.id), 'les membres des serveurs communs sont visibles (/api/users)')
assert((await call('DELETE', `/api/guilds/${g.id}/members/${a.user.id}`, null, b.token)).status === 403, 'personne ne peut expulser le propriétaire')
assert((await call('DELETE', `/api/guilds/${g.id}/members/${b.user.id}`, null, b.token)).status === 400, 'impossible de s\'expulser soi-même')
assert((await call('DELETE', `/api/guilds/${g.id}/members/${b.user.id}`, null, c.token)).status === 403, 'un membre ne peut pas expulser')
assert((await call('DELETE', `/api/guilds/${g.id}/members/${c.user.id}`, null, b.token)).status === 204, 'un admin expulse un membre')
assert((await call('GET', '/api/guilds', null, c.token)).body.length === 0, 'l\'expulsé n\'a plus le serveur')
assert((await call('GET', `/api/conversations/${general.conversation_id}/messages`, null, c.token)).status === 403, 'l\'expulsé ne lit plus le salon')
await call('POST', `/api/invites/${inv.code}`, null, c.token)
assert((await call('PUT', `/api/guilds/${g.id}/bans/${c.user.id}`, null, b.token)).status === 204, 'un admin bannit un membre')
const bans = (await call('GET', `/api/guilds/${g.id}/bans`, null, a.token)).body
assert(bans.length === 1 && bans[0].id === c.user.id, 'liste des bannis')
const cBack = await call('POST', `/api/invites/${inv.code}`, null, c.token)
assert(cBack.status === 403 && /banni/.test(cBack.body.error), 'un banni ne peut pas revenir')
assert((await call('DELETE', `/api/guilds/${g.id}/bans/${c.user.id}`, null, a.token)).status === 204, 'débannissement')

// Salons : suppression, mais pas du dernier salon texte
assert((await call('DELETE', `/api/channels/${ch.id}`, null, b.token)).status === 204, 'salon supprimé')
const last = await call('DELETE', `/api/channels/${general.id}`, null, a.token)
assert(last.status === 400, 'impossible de supprimer le dernier salon texte')

// Invitation révoquée
assert((await call('DELETE', `/api/invites/${forever.code}`, null, a.token)).status === 204, 'invitation révoquée')
assert((await call('GET', `/api/invites/${forever.code}`, null, b.token)).status === 404, 'invitation révoquée : 404')

// Quitter
const ownerLeave = await call('DELETE', `/api/guilds/${g.id}/members/me`, null, a.token)
assert(ownerLeave.status === 400 && /transfère ou supprime/.test(ownerLeave.body.error), 'le propriétaire ne peut pas quitter')
events.length = 0
assert((await call('DELETE', `/api/guilds/${g.id}/members/me`, null, b.token)).status === 204, 'Hugo quitte le serveur')
await sleep(200)
assert(events.some((e) => e.type === 'guild_removed' && e.guild_id === g.id), 'gateway : guild_removed après avoir quitté')
assert((await call('GET', `/api/guilds/${g.id}/members`, null, b.token)).status === 404, 'plus membre : 404')

// Transfert de propriété puis suppression
await call('POST', `/api/invites/${inv.code}`, null, b.token)
assert((await call('PATCH', `/api/guilds/${g.id}/members/${b.user.id}`, { role: 'owner' }, a.token)).status === 204, 'transfert de propriété')
const gA = (await call('GET', '/api/guilds', null, a.token)).body[0]
assert(gA.my_role === 'admin' && gA.owner_id === b.user.id, 'l\'ancien propriétaire devient admin')
events.length = 0
assert((await call('DELETE', `/api/guilds/${g.id}`, null, b.token)).status === 204, 'serveur supprimé par son propriétaire')
await sleep(200)
assert(events.some((e) => e.type === 'guild_removed' && e.guild_id === g.id), 'gateway : guild_removed après suppression')
assert((await call('GET', '/api/guilds', null, a.token)).body.length === 0, 'le serveur a disparu pour tout le monde')

// ---------------------------------------------------------------- chat riche
const post = (conv, content, token, extra = {}) => call('POST', `/api/conversations/${conv}/messages`, { content, ...extra }, token)
const plain = (await post(dm.id, 'Message simple', a.token)).body
assert(plain.edited_at === null && plain.reply_to === null && Array.isArray(plain.reactions) && plain.reactions.length === 0,
  'message envoyé avec edited_at, reply_to et reactions vides')

events.length = 0
const edit = await call('PATCH', `/api/messages/${sent.id}`, { content: '  Salut Hugo, ça va ?  ' }, a.token)
assert(edit.status === 200 && edit.body.content === 'Salut Hugo, ça va ?' && edit.body.edited_at, 'modifier son message (espaces retirés, edited_at)')
await sleep(200)
assert(events.some((e) => e.type === 'message_updated' && e.message.id === sent.id && e.message.content === 'Salut Hugo, ça va ?'), 'gateway : message_updated après modification')
assert((await call('PATCH', `/api/messages/${sent.id}`, { content: '​ ' }, a.token)).status === 400, 'modification vide refusée')
const editOther = await call('PATCH', `/api/messages/${sent.id}`, { content: 'piraté' }, b.token)
assert(editOther.status === 403, 'interdit de modifier le message d\'un autre (403)')
assert((await call('PATCH', `/api/messages/${sent.id}`, { content: 'x' }, c.token)).status === 404, 'un intrus ne voit pas le message (404)')
assert((await call('DELETE', `/api/messages/${sent.id}`, null, b.token)).status === 403, 'en MP, impossible de supprimer le message de l\'autre')

const reply = await post(dm.id, 'Oui et toi ?', b.token, { reply_to_id: sent.id })
assert(reply.status === 200 && reply.body.reply_to?.id === sent.id && reply.body.reply_to.author_id === a.user.id
  && reply.body.reply_to.content === 'Salut Hugo, ça va ?', 'répondre à un message (citation renvoyée)')
const long = (await post(dm.id, 'x'.repeat(300), a.token)).body
const replyLong = (await post(dm.id, 'ok', b.token, { reply_to_id: long.id })).body
assert(replyLong.reply_to.content.length === 120, 'citation tronquée à 120 caractères')

// Réactions
events.length = 0
const r1 = await call('PUT', `/api/messages/${reply.body.id}/reactions/${encodeURIComponent('👍')}`, null, a.token)
assert(r1.status === 200 && r1.body.reactions.length === 1 && r1.body.reactions[0].emoji === '👍' && r1.body.reactions[0].user_ids[0] === a.user.id, 'réaction ajoutée')
await sleep(200)
assert(events.some((e) => e.type === 'message_updated' && e.message.id === reply.body.id && e.message.reactions[0]?.emoji === '👍'), 'gateway : message_updated reçu par l\'autre après une réaction')
const r2 = (await call('PUT', `/api/messages/${reply.body.id}/reactions/${encodeURIComponent('👍')}`, null, b.token)).body
assert(r2.reactions[0].user_ids.length === 2, 'deux personnes sur la même réaction')
const r3 = (await call('PUT', `/api/messages/${reply.body.id}/reactions/${encodeURIComponent('👍')}`, null, b.token)).body
assert(r3.reactions[0].user_ids.length === 2, 'réagir deux fois : sans effet')
const fam = '👨‍👩‍👧'
assert((await call('PUT', `/api/messages/${reply.body.id}/reactions/${encodeURIComponent(fam)}`, null, b.token)).status === 200, 'emoji composé (ZWJ) accepté')
assert((await call('PUT', `/api/messages/${reply.body.id}/reactions/lol`, null, a.token)).status === 400, 'réaction en texte ASCII refusée')
assert((await call('PUT', `/api/messages/${reply.body.id}/reactions/${encodeURIComponent('é')}`, null, a.token)).status === 400, 'réaction en lettre refusée')
assert((await call('PUT', `/api/messages/${reply.body.id}/reactions/${encodeURIComponent('😀'.repeat(9))}`, null, a.token)).status === 400, 'réaction de plus de 32 octets refusée')
assert((await call('PUT', `/api/messages/${reply.body.id}/reactions/${encodeURIComponent('👍')}`, null, c.token)).status === 404, 'un intrus ne peut pas réagir')
events.length = 0
const r4 = (await call('DELETE', `/api/messages/${reply.body.id}/reactions/${encodeURIComponent('👍')}`, null, a.token)).body
assert(r4.reactions.find((x) => x.emoji === '👍').user_ids.join() === b.user.id, 'réaction retirée')
await sleep(200)
assert(events.some((e) => e.type === 'message_updated' && e.message.id === reply.body.id), 'gateway : message_updated après retrait')
const EMO = ['😀','😂','😍','😎','😭','😡','👍','👎','🙏','🔥','🎉','💯','❤️','💔','👀','🤔','😴','🤯','🥳','😇','🍕']
let lastStatus = 0
for (const e of EMO) lastStatus = (await call('PUT', `/api/messages/${plain.id}/reactions/${encodeURIComponent(e)}`, null, a.token)).status
assert(lastStatus === 400, '20 emojis différents maximum par message')

const hist2 = (await call('GET', `/api/conversations/${dm.id}/messages`, null, b.token)).body
const hReply = hist2.find((m) => m.id === reply.body.id)
const hSent = hist2.find((m) => m.id === sent.id)
assert(hSent.edited_at && hReply.reply_to?.id === sent.id && hReply.reactions.length === 2 && hist2.find((m) => m.id === plain.id).reactions.length === 20,
  'historique : edited_at, reply_to et reactions')

// Suppression
events.length = 0
assert((await call('DELETE', `/api/messages/${sent.id}`, null, a.token)).status === 204, 'supprimer son message')
await sleep(200)
assert(events.some((e) => e.type === 'message_deleted' && e.message_id === sent.id && e.conversation_id === dm.id), 'gateway : message_deleted reçu')
const hist3 = (await call('GET', `/api/conversations/${dm.id}/messages`, null, b.token)).body
assert(!hist3.some((m) => m.id === sent.id) && hist3.find((m) => m.id === reply.body.id).reply_to === null, 'message disparu, la réponse reste sans citation')
assert((await call('DELETE', `/api/messages/${sent.id}`, null, a.token)).status === 404, 'supprimer deux fois : 404')

// Salon de serveur : modération par le propriétaire et un admin
const g2 = (await call('POST', '/api/guilds', { name: 'Modération' }, a.token)).body
const inv2 = (await call('POST', `/api/guilds/${g2.id}/invites`, {}, a.token)).body
await call('POST', `/api/invites/${inv2.code}`, null, b.token)
await call('POST', `/api/invites/${inv2.code}`, null, c.token)
const gconv = g2.channels.find((c) => c.kind === 'text').conversation_id
const mB = (await post(gconv, 'message de Hugo', b.token)).body
const mB2 = (await post(gconv, 'autre message de Hugo', b.token)).body
const mA = (await post(gconv, 'message de Léa', a.token)).body
assert((await call('DELETE', `/api/messages/${mA.id}`, null, c.token)).status === 403, 'un membre simple ne supprime pas le message d\'un autre')
assert((await post(dm.id, 'réponse croisée', a.token, { reply_to_id: mB.id })).status === 400, 'reply_to d\'une autre discussion refusé (400)')
assert((await post(gconv, 'réponse fantôme', a.token, { reply_to_id: crypto.randomUUID() })).status === 400, 'reply_to inconnu refusé (400)')
events.length = 0
assert((await call('DELETE', `/api/messages/${mB.id}`, null, a.token)).status === 204, 'le propriétaire du serveur supprime le message d\'un membre')
await sleep(200)
assert(events.some((e) => e.type === 'message_deleted' && e.message_id === mB.id), 'gateway : message_deleted dans un salon')
assert((await call('PATCH', `/api/guilds/${g2.id}/members/${c.user.id}`, { role: 'admin' }, a.token)).status === 204, 'Intrus promu admin')
assert((await call('DELETE', `/api/messages/${mB2.id}`, null, c.token)).status === 204, 'un admin du serveur supprime le message d\'un membre')
assert((await call('PATCH', `/api/messages/${mA.id}`, { content: 'modéré' }, c.token)).status === 403, 'un admin ne peut pas modifier le message d\'un autre')
await call('DELETE', `/api/guilds/${g2.id}`, null, a.token)

const d = (await call('POST', '/api/register', { username: 'neuf' + rnd, password: 'motdepasse4', invite: INVITE })).body
const dConvs = (await call('GET', '/api/conversations', null, d.token)).body
const dGuilds = (await call('GET', '/api/guilds', null, d.token)).body
assert(dConvs.length === 0 && dGuilds.length === 0, 'un nouvel inscrit n\'a aucune discussion ni serveur')

// --- webhooks LiveKit : signature obligatoire
const hook = (body, auth) => fetch(BASE + '/api/livekit/webhook', {
  method: 'POST',
  headers: { 'Content-Type': 'application/webhook+json', ...(auth ? { Authorization: auth } : {}) },
  body: JSON.stringify(body),
}).then((r) => r.status)
const fakeLeft = { event: 'participant_left', room: { name: dm.id }, participant: { identity: a.user.id, sid: 'PA_x' } }
assert(await hook(fakeLeft, 'eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJ4In0.c2lnbmF0dXJl') === 401, 'webhook LiveKit : signature fausse refusée (401)')
assert(await hook(fakeLeft) === 401, 'webhook LiveKit : sans signature, refusé (401)')

// --- appels vocaux (si le serveur a LiveKit configuré)
const vs0 = await call('GET', '/api/voice/states', null, a.token)
assert(vs0.status === 200 && Array.isArray(vs0.body), 'voice/states répond')
const wsA = await openWs(a.token)
events.length = 0
const vj = await call('POST', '/api/voice/join', { room_id: dm.id }, a.token)
if (vj.status === 503 || (vj.status >= 400 && /appels/.test(vj.body?.error ?? ''))) {
  console.log('(appels désactivés sur ce serveur : tests vocaux sautés)')
} else {
  assert(vj.status === 200 && vj.body.token.split('.').length === 3 && vj.body.kind === 'conv', 'ticket d\'appel délivré pour une discussion')
  await sleep(200)
  assert(events.some((e) => e.type === 'call_ring' && e.conversation_id === dm.id && e.from === a.user.id), 'gateway : ça sonne chez l\'autre')
  assert(events.some((e) => e.type === 'voice_state' && e.room_id === dm.id && e.user_ids.includes(a.user.id)), 'gateway : voice_state reçu')
  assert((await call('POST', '/api/voice/join', { room_id: dm.id }, d.token)).status === 404, 'un inconnu ne peut pas entrer dans l\'appel')
  const g3 = (await call('POST', '/api/guilds', { name: 'Vocal test' }, a.token)).body
  const tconv = g3.channels.find((c) => c.kind === 'text').conversation_id
  assert((await call('POST', '/api/voice/join', { room_id: tconv }, a.token)).status === 400, 'pas d\'appel dans un salon texte')
  const vch = g3.channels.find((c) => c.kind === 'voice')
  let last = dm.id
  if (vch) {
    last = vch.id
    const r = await call('POST', '/api/voice/join', { room_id: vch.id }, a.token)
    assert(r.status === 200 && r.body.kind === 'channel', 'entrer dans un salon vocal de son serveur')
    assert((await call('POST', '/api/voice/join', { room_id: vch.id }, b.token)).status === 404, 'salon vocal refusé à un non-membre')
    await sleep(200)
    assert(wsA.events.some((e) => e.type === 'voice_ended' && e.room_id === dm.id && e.reason === 'replaced'), 'changer d\'appel : voice_ended (replaced) pour l\'ancien appel')
    assert((await call('POST', '/api/voice/leave', { room_id: dm.id }, a.token)).status === 204, 'quitter un ancien appel (room_id) : sans effet')
    assert((await call('GET', '/api/voice/states', null, a.token)).body.some((v) => v.room_id === vch.id && v.user_ids.includes(a.user.id)), '... on reste dans l\'appel en cours')
  }
  events.length = 0
  assert((await call('POST', '/api/voice/leave', null, a.token)).status === 204, 'quitter l\'appel')
  await sleep(200)
  const vs = (await call('GET', '/api/voice/states', null, a.token)).body
  assert(!vs.some((v) => v.room_id === last), 'plus personne dans l\'appel après être parti')

  // ring: false (reconnexion après une coupure) : on rejoint sans faire sonner
  events.length = 0
  const quiet = await call('POST', '/api/voice/join', { room_id: dm.id, ring: false }, a.token)
  assert(quiet.status === 200, 'rejoindre avec ring: false')
  await sleep(300)
  assert(!events.some((e) => e.type === 'call_ring'), 'ring: false : ça ne sonne pas chez l\'autre')
  assert(events.some((e) => e.type === 'voice_state' && e.room_id === dm.id && e.user_ids.includes(a.user.id)), 'ring: false : voice_state envoyé quand même')

  // Webhooks signés (si la clé LiveKit est fournie au test) : LiveKit dit que Léa est partie → elle sort de l'appel.
  const KEY = process.env.LIVEKIT_API_KEY, SECRET = process.env.LIVEKIT_API_SECRET
  if (KEY && SECRET) {
    const b64 = (x) => Buffer.from(x).toString('base64url')
    const signed = (body) => {
      const raw = JSON.stringify(body)
      const now = Math.floor(Date.now() / 1000)
      const claims = { iss: KEY, nbf: now - 5, exp: now + 300, sha256: createHash('sha256').update(raw).digest('base64') }
      const unsigned = b64('{"alg":"HS256","typ":"JWT"}') + '.' + b64(JSON.stringify(claims))
      return { raw, auth: unsigned + '.' + createHmac('sha256', SECRET).update(unsigned).digest('base64url') }
    }
    const send = ({ raw, auth }) => fetch(BASE + '/api/livekit/webhook', { method: 'POST', headers: { 'Content-Type': 'application/webhook+json', Authorization: auth }, body: raw }).then((r) => r.status)
    const joinedEv = signed({ event: 'participant_joined', room: { name: dm.id }, participant: { identity: a.user.id, sid: 'PA_test1' } })
    assert(await send(joinedEv) === 200, 'webhook signé accepté (participant_joined)')
    const tampered = signed({ event: 'room_finished', room: { name: dm.id } })
    tampered.raw = tampered.raw.replace('room_finished', 'room_started')
    assert(await send(tampered) === 401, 'webhook signé mais corps modifié : refusé (401)')
    events.length = 0
    wsA.events.length = 0
    assert(await send(signed({ event: 'participant_left', room: { name: dm.id }, participant: { identity: a.user.id, sid: 'PA_ancien' } })) === 200, 'webhook participant_left d\'une ancienne session')
    await sleep(200)
    assert((await call('GET', '/api/voice/states', null, b.token)).body.some((v) => v.room_id === dm.id), '... ignoré (autre session LiveKit)')
    assert(await send(signed({ event: 'participant_left', room: { name: dm.id }, participant: { identity: a.user.id, sid: 'PA_test1' } })) === 200, 'webhook participant_left de la session en cours')
    await sleep(300)
    assert(events.some((e) => e.type === 'voice_state' && e.room_id === dm.id && e.user_ids.length === 0), 'LiveKit a perdu Léa : appel vide pour Hugo (voice_state)')
    assert(wsA.events.some((e) => e.type === 'voice_ended' && e.room_id === dm.id && e.reason === 'left'), '... et voice_ended (left) pour Léa')
  } else {
    console.log('(LIVEKIT_API_KEY / LIVEKIT_API_SECRET absents : webhooks signés non testés)')
  }
  await call('POST', '/api/voice/leave', null, a.token)

  // Expulsé pendant un appel de salon vocal : voice_ended (kicked), et l'appel se vide pour les autres
  if (vch) {
    const inv3 = (await call('POST', `/api/guilds/${g3.id}/invites`, {}, a.token)).body
    assert((await call('POST', `/api/invites/${inv3.code}`, null, b.token)).status === 200, 'Hugo rejoint le serveur vocal')
    const hj = await call('POST', '/api/voice/join', { room_id: vch.id }, b.token)
    assert(hj.status === 200 && hj.body.kind === 'channel', 'Hugo entre dans le salon vocal')
    await sleep(200)
    events.length = 0
    wsA.events.length = 0
    assert((await call('DELETE', `/api/guilds/${g3.id}/members/${b.user.id}`, null, a.token)).status === 204, 'Léa expulse Hugo pendant l\'appel')
    await sleep(300)
    assert(events.some((e) => e.type === 'voice_ended' && e.room_id === vch.id && e.reason === 'kicked'), 'l\'expulsé reçoit voice_ended (kicked)')
    assert(wsA.events.some((e) => e.type === 'voice_state' && e.room_id === vch.id && !e.user_ids.includes(b.user.id)), 'les autres voient l\'appel sans lui')
    assert(!(await call('GET', '/api/voice/states', null, a.token)).body.some((v) => v.room_id === vch.id), 'plus personne dans le salon vocal')

    // Salon vocal supprimé pendant un appel : voice_ended (deleted)
    await call('POST', `/api/invites/${inv3.code}`, null, b.token)
    assert((await call('POST', '/api/voice/join', { room_id: vch.id }, b.token)).status === 200, 'Hugo revient dans le salon vocal')
    await sleep(200)
    events.length = 0
    wsA.events.length = 0
    assert((await call('DELETE', `/api/channels/${vch.id}`, null, a.token)).status === 204, 'Léa supprime le salon vocal pendant l\'appel')
    await sleep(300)
    assert(events.some((e) => e.type === 'voice_ended' && e.room_id === vch.id && e.reason === 'deleted'), 'celui qui y était reçoit voice_ended (deleted)')
    assert(wsA.events.some((e) => e.type === 'voice_state' && e.room_id === vch.id && e.user_ids.length === 0), 'l\'appel du salon supprimé est vide pour les autres')
    assert((await call('POST', '/api/voice/join', { room_id: vch.id }, b.token)).status === 404, 'salon vocal supprimé : on ne peut plus y entrer')
  }
  await call('DELETE', `/api/guilds/${g3.id}`, null, a.token)
}
wsA.sock.close()

// Présence et changements de nom : seulement aux contacts
const dWs = await openWs(d.token)
assert(dWs.events[0]?.type === 'hello' && !dWs.events[0].online.includes(b.user.id) && dWs.events[0].online.includes(d.user.id), 'hello : un inconnu ne voit pas qui est en ligne')
const watcher = await openWs(a.token)
assert(watcher.events[0]?.online.includes(b.user.id), 'hello : Léa voit son ami Hugo en ligne')
await call('PATCH', '/api/me', { display_name: 'Hugo C.' }, b.token)
await sleep(300)
assert(watcher.events.some((e) => e.type === 'user_updated' && e.user.display_name === 'Hugo C.'), 'user_updated envoyé aux amis')
const leak = dWs.events.filter((e) => (e.type === 'user_updated' && e.user.id !== d.user.id) || (e.type === 'presence' && e.user_id !== d.user.id))
assert(leak.length === 0, `ni user_updated ni présence des autres pour un inconnu (${JSON.stringify(leak)})`)
watcher.sock.close()

// Fichiers envoyés : stockés par le serveur, servis sans connexion avec le bon type
const e = (await call('POST', '/api/register', { username: 'solo' + rnd, password: 'motdepasse5', invite: INVITE })).body
assert(e?.token, 'un compte isolé (aucun contact) créé')
async function upload(token, bytes, type, name, extra = {}) {
  const r = await fetch(BASE + '/api/uploads', {
    method: 'POST',
    headers: { 'Content-Type': type, 'X-Filename': encodeURIComponent(name), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra },
    body: bytes,
  })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
assert((await upload(null, PNG, 'image/png', 'x.png')).status === 401, 'envoi de fichier sans connexion refusé')
const up = await upload(a.token, PNG, 'text/plain', 'chat été.png', { 'X-Width': '1', 'X-Height': '1' })
assert(up.status === 200 && up.body.mime === 'image/png' && up.body.size === PNG.length && up.body.width === 1, 'image envoyée : vrai type lu dans les octets')
assert(up.body.filename === 'chat été.png' && up.body.url.startsWith(`/files/${up.body.id}/`), 'nom de fichier et URL relative')
const fileRes = await fetch(BASE + up.body.url)
const fileBytes = Buffer.from(await fileRes.arrayBuffer())
assert(fileRes.status === 200 && fileRes.headers.get('content-type') === 'image/png' && fileBytes.equals(PNG), 'fichier servi sans connexion, type image/png')
assert(fileRes.headers.get('x-content-type-options') === 'nosniff' && /^inline/.test(fileRes.headers.get('content-disposition')), 'nosniff et affichage en ligne')
assert(/immutable/.test(fileRes.headers.get('cache-control')) && /sandbox/.test(fileRes.headers.get('content-security-policy')), 'cache long et CSP restrictive')
const ranged = await fetch(BASE + up.body.url, { headers: { Range: 'bytes=0-3' } })
assert(ranged.status === 206 && (await ranged.arrayBuffer()).byteLength === 4, 'lecture partielle (Range) pour les vidéos')
assert((await fetch(BASE + `/files/${crypto.randomUUID()}/x.png`)).status === 404, 'fichier inconnu : 404')
const svg = await upload(a.token, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml', 'piège.svg')
assert(svg.status === 200, 'SVG accepté comme fichier')
const svgRes = await fetch(BASE + svg.body.url)
assert(/^attachment/.test(svgRes.headers.get('content-disposition')) && svgRes.headers.get('content-type') === 'application/octet-stream', 'SVG servi en téléchargement, jamais affiché')

// Messages avec pièces jointes
events.length = 0
const withFile = await call('POST', `/api/conversations/${dm.id}/messages`, { content: '', attachment_ids: [up.body.id, svg.body.id] }, a.token)
assert(withFile.status === 200 && withFile.body.content === '' && withFile.body.attachments.length === 2, 'message sans texte avec deux pièces jointes')
assert(withFile.body.attachments[0].id === up.body.id && withFile.body.attachments[0].url === up.body.url, 'pièces jointes dans l\'ordre, avec leur URL')
await sleep(300)
assert(events.some((ev) => ev.type === 'message_created' && ev.message.attachments?.length === 2), 'message_created contient les pièces jointes')
assert((await call('POST', `/api/conversations/${dm.id}/messages`, { content: 'encore', attachment_ids: [up.body.id] }, a.token)).status === 400, 'une pièce jointe ne sert qu\'une fois')
const foreign = await upload(e.token, PNG, 'image/png', 'autre.png')
assert((await call('POST', `/api/conversations/${dm.id}/messages`, { content: 'vol', attachment_ids: [foreign.body.id] }, a.token)).status === 400, 'impossible de joindre le fichier de quelqu\'un d\'autre')
assert((await call('POST', `/api/conversations/${dm.id}/messages`, { content: '' }, a.token)).status === 400, 'message vide sans pièce jointe refusé')
const filesHist = (await call('GET', `/api/conversations/${dm.id}/messages`, null, b.token)).body
assert(filesHist.find((m) => m.id === withFile.body.id)?.attachments.length === 2, 'historique : pièces jointes présentes')
const lastMsg = (await call('GET', '/api/conversations', null, b.token)).body.find((c) => c.id === dm.id).last_message
assert(lastMsg.id === withFile.body.id && lastMsg.attachments.length === 2, 'dernier message de la discussion : pièces jointes présentes')
assert((await call('DELETE', `/api/messages/${withFile.body.id}`, null, a.token)).status === 204, 'message avec pièces jointes supprimé')
assert((await fetch(BASE + up.body.url)).status === 404, 'ses fichiers ne sont plus servis')

// Aperçus de liens et proxy d'images : adresses internes refusées
const unf = (u, t = a.token) => call('GET', '/api/unfurl?url=' + encodeURIComponent(u), null, t)
assert((await unf('http://127.0.0.1:8080/')).status === 400, 'aperçu : 127.0.0.1 refusé')
assert((await unf('http://169.254.169.254/latest/meta-data/')).status === 400, 'aperçu : métadonnées cloud refusées')
assert((await unf('http://[::1]/')).status === 400 && (await unf('http://2130706433/')).status === 400, 'aperçu : ::1 et IP décimale refusées')
assert((await unf('file:///etc/passwd')).status === 400 && (await unf('http://localhost/')).status === 400, 'aperçu : file:// et localhost refusés')
assert((await unf('https://example.com/', null)).status === 401, 'aperçu : connexion requise')
assert((await call('GET', '/api/proxy?url=' + encodeURIComponent('https://example.com/a.png'))).status === 401, 'proxy : ni signature ni connexion → refusé')
assert((await call('GET', '/api/proxy?url=' + encodeURIComponent('https://example.com/a.png') + '&sig=' + '0'.repeat(32))).status === 401, 'proxy : fausse signature refusée')
assert((await call('GET', '/api/proxy?url=' + encodeURIComponent('http://10.0.0.1/a.png'), null, a.token)).status === 400, 'proxy : adresse interne refusée')
const gifs = await call('GET', '/api/gifs/trending', null, a.token)
assert(gifs.status === 503 ? /GIF/.test(gifs.body.error) : gifs.status !== 401, `GIF : ${gifs.status === 503 ? 'non configurés (503)' : 'configurés'}`)

// Profils : modification partielle, validation, visibilité
const prof = await call('PATCH', '/api/me/profile', { bio: 'Salut !\nJ\'aime les chats', pronouns: 'elle', accent: '#FF8800', deco: 'stars', banner: { kind: 'gradient', colors: ['#112233', '#abc'], angle: 90 } }, a.token)
assert(prof.status === 200 && prof.body.bio === 'Salut !\nJ\'aime les chats' && prof.body.accent === '#ff8800' && prof.body.banner.colors.length === 2, 'profil modifié')
assert(prof.body.display_name === 'Léa' && prof.body.status === 'online', 'champs non envoyés inchangés')
assert((await call('PATCH', '/api/me/profile', { accent: 'orange' }, a.token)).status === 400, 'couleur invalide refusée')
assert((await call('PATCH', '/api/me/profile', { bio: 'x'.repeat(191) }, a.token)).status === 400, 'bio trop longue refusée')
const unknown = await call('PATCH', '/api/me/profile', { couleur: 1 }, a.token)
assert(unknown.status === 400 && /couleur/.test(unknown.body.error), 'champ inconnu refusé proprement')
assert((await call('PATCH', '/api/me/profile', { custom_deco_code: 'x'.repeat(8193) }, a.token)).status === 400, 'code personnalisé limité à 8 Ko')
const av = await upload(a.token, PNG, 'image/png', 'avatar.png')
const svg2 = await upload(a.token, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml', 'a.svg')
assert((await call('PATCH', '/api/me/profile', { avatar_id: svg2.body.id }, a.token)).status === 400, 'un SVG ne peut pas être un avatar')
assert((await call('PATCH', '/api/me/profile', { avatar_id: foreign.body.id }, a.token)).status === 400, 'l\'image d\'un autre ne peut pas être mon avatar')
const withAv = await call('PATCH', '/api/me/profile', { avatar_id: av.body.id }, a.token)
assert(withAv.status === 200 && withAv.body.avatar_url === `/files/${av.body.id}/avatar`, 'avatar défini')
assert((await fetch(BASE + withAv.body.avatar_url)).headers.get('content-type') === 'image/png', 'avatar servi')
assert((await call('POST', `/api/conversations/${dm.id}/messages`, { content: 'x', attachment_ids: [av.body.id] }, a.token)).status === 400, 'l\'avatar ne peut pas servir de pièce jointe')
const seenByFriend = await call('GET', `/api/users/${a.user.id}/profile`, null, b.token)
assert(seenByFriend.status === 200 && seenByFriend.body.pronouns === 'elle' && seenByFriend.body.deco === 'stars', 'un ami voit le profil')
assert((await call('GET', `/api/users/${a.user.id}/profile`, null, e.token)).status === 404, 'un inconnu ne voit pas le profil (404)')
assert((await call('GET', `/api/users/${e.user.id}/profile`, null, e.token)).status === 200, 'chacun voit son propre profil')
const friendsB = (await call('GET', '/api/friends', null, b.token)).body.friends
assert(friendsB.find((u) => u.id === a.user.id)?.avatar_url === withAv.body.avatar_url, 'la forme publique (amis) contient avatar_url')

// Statut : invisible = hors ligne pour les autres, statut personnalisé qui expire
const lea = await openWs(a.token)
assert(lea.events[0]?.online.includes(b.user.id) && lea.events[0].statuses?.[b.user.id] === 'online', 'hello : statut des amis en ligne')
lea.events.length = 0
events.length = 0
assert((await call('PATCH', '/api/me/profile', { status: 'invisible' }, b.token)).status === 200, 'Hugo passe invisible')
await sleep(300)
assert(lea.events.some((ev) => ev.type === 'presence' && ev.user_id === b.user.id && ev.online === false && ev.status === 'offline'), 'Léa voit Hugo hors ligne')
assert(events.some((ev) => ev.type === 'user_updated' && ev.user.id === b.user.id && ev.user.status === 'invisible'), 'Hugo reçoit encore tout, et voit son vrai statut')
assert((await call('GET', `/api/users/${b.user.id}/profile`, null, a.token)).body.status === 'offline', 'profil : invisible apparaît hors ligne')
assert((await call('GET', '/api/me', null, b.token)).body.status === 'invisible', '/api/me : son vrai statut')
const lea2 = await openWs(a.token)
assert(!lea2.events[0]?.online.includes(b.user.id), 'hello : un invisible n\'est pas en ligne')
lea2.sock.close()
lea.events.length = 0
await call('PATCH', '/api/me/profile', { status: 'dnd' }, b.token)
await sleep(300)
assert(lea.events.some((ev) => ev.type === 'presence' && ev.user_id === b.user.id && ev.online && ev.status === 'dnd'), 'Hugo revient en « ne pas déranger »')
const soon = new Date(Date.now() + 1500).toISOString()
await call('PATCH', '/api/me/profile', { custom_status: { text: 'En pause', emoji: '☕', expires_at: soon } }, b.token)
await sleep(300)
assert(lea.events.some((ev) => ev.type === 'presence' && ev.custom_status?.text === 'En pause'), 'statut personnalisé envoyé en temps réel')
assert((await call('GET', `/api/users/${b.user.id}/profile`, null, a.token)).body.custom_status?.emoji === '☕', 'statut personnalisé visible')
await sleep(1500)
assert((await call('GET', `/api/users/${b.user.id}/profile`, null, a.token)).body.custom_status === null, 'statut personnalisé expiré : null')
await call('PATCH', '/api/me/profile', { status: 'online', custom_status: null }, b.token)
lea.sock.close()

// Déconnexion partout : la WebSocket est fermée avec 4001
await call('POST', '/api/logout-all', null, d.token)
const dCut = await closedWithin(dWs)
assert(dCut?.code === 4001 && dCut.reason === 'session_revoked', 'déconnexion partout : gateway fermé (4001)')

ws.close()
console.log('\nTous les tests passent.')
