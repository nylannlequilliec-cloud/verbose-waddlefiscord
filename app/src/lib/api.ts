// Client du serveur Fiscord : REST pour les actions, WebSocket (« gateway ») pour le temps réel.
export interface User { id: string; username: string; display_name: string }
export interface Message { id: string; conversation_id: string; author_id: string; content: string; created_at: string }
export interface Conversation { id: string; name: string | null; is_group: boolean; members: User[]; last_message: Message | null }

export type ServerEvent =
  | { type: 'hello'; user: User; online: string[] }
  | { type: 'message_created'; message: Message }
  | { type: 'conversation_created'; conversation: Conversation }
  | { type: 'typing'; conversation_id: string; user_id: string }
  | { type: 'presence'; user_id: string; online: boolean }
  | { type: 'user_updated'; user: User }
  | { type: 'pong' }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export class Api {
  constructor(public base: string, public token: string | null = null) {
    this.base = base.replace(/\/+$/, '')
  }

  async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response
    try {
      res = await fetch(this.base + path, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
    } catch {
      throw new ApiError(0, 'Serveur injoignable. Vérifie l\'adresse et qu\'il tourne.')
    }
    if (!res.ok) {
      let msg = res.statusText
      try { msg = (await res.json()).error ?? msg } catch { /* pas de JSON */ }
      if (res.status === 401) msg = msg === 'non connecté' ? 'Pseudo ou mot de passe incorrect' : msg
      if (res.status === 403 && path === '/api/register') msg = 'Code d\'invitation invalide'
      throw new ApiError(res.status, msg)
    }
    return res.json() as Promise<T>
  }

  register(username: string, password: string, invite: string, display_name?: string) {
    return this.req<{ token: string; user: User }>('POST', '/api/register', { username, password, invite, display_name })
  }
  login(username: string, password: string) {
    return this.req<{ token: string; user: User }>('POST', '/api/login', { username, password })
  }
  logout() { return this.req('POST', '/api/logout') }
  me() { return this.req<User>('GET', '/api/me') }
  updateMe(display_name: string) { return this.req<User>('PATCH', '/api/me', { display_name }) }
  users() { return this.req<User[]>('GET', '/api/users') }
  conversations() { return this.req<Conversation[]>('GET', '/api/conversations') }
  createConversation(member_ids: string[], name?: string) {
    return this.req<Conversation>('POST', '/api/conversations', { member_ids, name })
  }
  messages(conv: string, before?: string) {
    const q = before ? '?before=' + encodeURIComponent(before) : ''
    return this.req<Message[]>('GET', `/api/conversations/${conv}/messages${q}`)
  }
  send(conv: string, content: string) {
    return this.req<Message>('POST', `/api/conversations/${conv}/messages`, { content })
  }

  wsUrl() {
    return this.base.replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(this.token ?? '')
  }
}

/** Gateway avec reconnexion automatique (backoff 1 s → 15 s) et ping toutes les 25 s. */
export class Gateway {
  private ws: WebSocket | null = null
  private retry = 1000
  private closed = false
  private ping: ReturnType<typeof setInterval> | undefined

  constructor(private url: () => string, private onEvent: (e: ServerEvent) => void, private onState: (s: 'on' | 'off') => void) {}

  connect() {
    this.closed = false
    const ws = new WebSocket(this.url())
    this.ws = ws
    ws.onopen = () => {
      this.retry = 1000
      this.onState('on')
      clearInterval(this.ping)
      this.ping = setInterval(() => this.send({ type: 'ping' }), 25000)
    }
    ws.onmessage = (m) => { try { this.onEvent(JSON.parse(m.data)) } catch { /* ignore */ } }
    ws.onclose = () => {
      clearInterval(this.ping)
      this.onState('off')
      if (!this.closed) setTimeout(() => this.connect(), (this.retry = Math.min(this.retry * 2, 15000)))
    }
  }

  send(ev: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(ev))
  }

  close() {
    this.closed = true
    clearInterval(this.ping)
    this.ws?.close()
  }
}
