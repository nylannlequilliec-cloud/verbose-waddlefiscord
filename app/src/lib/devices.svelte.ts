// Micros et sorties son de l'appareil (comme le menu « Périphériques » de Discord).
// Le navigateur ne donne le nom des appareils qu'après avoir autorisé le micro une fois :
// sans ça, la liste est vide et on propose un bouton pour l'autoriser.

export interface Dev { id: string; label: string }

const android = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

/** Choisir la sortie son : seulement là où setSinkId existe (pas dans la WebView Android). */
export const canPickOutput = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype && !android

/** Nom d'erreur du micro → explication courte. */
export function micErrorText(name: string, msg = ''): string {
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return /system/i.test(msg) ? 'Le système bloque le micro pour les applis.' : 'Micro refusé.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Aucun micro trouvé.'
  // Windows renvoie aussi cette erreur quand il bloque le micro pour les applis de bureau.
  if (name === 'NotReadableError' || name === 'AbortError') return 'Le micro ne démarre pas : occupé par une autre appli, débranché ou bloqué par le système.'
  return 'Micro indisponible.'
}

function clean(list: MediaDeviceInfo[], kind: MediaDeviceKind): Dev[] {
  return list
    .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'communications')
    .map((d) => ({
      id: d.deviceId === 'default' ? '' : d.deviceId,
      label: d.deviceId === 'default' ? 'Par défaut' + (d.label ? ' · ' + d.label.replace(/^(Default|Par défaut)\s*-\s*/i, '') : '') : d.label || 'Appareil sans nom',
    }))
}

class Devices {
  inputs = $state<Dev[]>([])
  outputs = $state<Dev[]>([])
  /** Les noms des appareils sont visibles (le micro a été autorisé au moins une fois). */
  labeled = $state(false)
  /** Dernière erreur en demandant le micro (pour la liste). */
  error = $state('')
  private started = false
  private listeners = new Set<() => void>()

  /** Appelé quand on branche / débranche un appareil. */
  onChange(f: () => void) { this.listeners.add(f); return () => this.listeners.delete(f) }

  start() {
    if (this.started || typeof navigator === 'undefined' || !navigator.mediaDevices) return
    this.started = true
    navigator.mediaDevices.addEventListener?.('devicechange', async () => {
      await this.refresh()
      for (const f of this.listeners) f()
    })
    this.refresh()
  }

  async refresh() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices()
      this.labeled = all.some((d) => d.kind === 'audioinput' && !!d.label)
      const ins = clean(all, 'audioinput')
      const outs = clean(all, 'audiooutput')
      // Toujours une entrée « Par défaut » en tête (id vide).
      if (!ins.some((d) => d.id === '')) ins.unshift({ id: '', label: 'Par défaut' })
      if (!outs.some((d) => d.id === '')) outs.unshift({ id: '', label: 'Par défaut' })
      this.inputs = this.labeled ? ins : ins.filter((d) => d.id === '')
      this.outputs = this.labeled ? outs : outs.filter((d) => d.id === '')
    } catch { /* pas de mediaDevices (page non sécurisée) */ }
  }

  /** Demande le micro une fois, juste pour pouvoir afficher le nom des appareils. */
  async unlock(): Promise<boolean> {
    this.error = ''
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true })
      s.getTracks().forEach((t) => t.stop())
      await this.refresh()
      return true
    } catch (e) {
      this.error = micErrorText((e as Error).name, (e as Error).message)
      return false
    }
  }

  /** L'appareil choisi s'il est branché, sinon celui par défaut (''). */
  pick(kind: 'in' | 'out', id: string): string {
    if (!id) return ''
    const list = kind === 'in' ? this.inputs : this.outputs
    // Liste pas encore connue (pas de permission) : on fait confiance au réglage.
    if (!this.labeled) return id
    return list.some((d) => d.id === id) ? id : ''
  }
}

export const devices = new Devices()
