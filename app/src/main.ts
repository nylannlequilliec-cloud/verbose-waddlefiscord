import { mount } from 'svelte'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/700.css'
import '@fontsource/space-grotesk/500.css'
import '@fontsource/space-grotesk/700.css'
import '@fontsource/jetbrains-mono/400.css'
import './app.css'
import App from './App.svelte'

const app = mount(App, { target: document.getElementById('app')! })

export default app

// Hauteur réellement visible (clavier ouvert compris) : l'interface se cale dessus au lieu de passer dessous.
const vv = window.visualViewport
if (vv) {
  const root = document.documentElement
  const fit = () => {
    root.style.setProperty('--vh', Math.round(vv.height) + 'px')
    if (window.scrollY) window.scrollTo(0, 0)
    // Clavier ouvert sur téléphone (peu de hauteur visible + on écrit) : classe `kb`, qui range la barre
    // du haut et les bandes pour laisser la place aux messages (voir app.css).
    const a = document.activeElement
    const typing = !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit)$/.test((a as HTMLInputElement).type)))
    root.classList.toggle('kb', typing && vv.height < 520 && innerWidth <= 760)
  }
  vv.addEventListener('resize', fit)
  vv.addEventListener('scroll', fit)
  addEventListener('focusin', () => setTimeout(fit, 50))
  addEventListener('focusout', () => setTimeout(fit, 50))
  fit()
}
