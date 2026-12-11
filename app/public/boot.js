// Avant le code de l'app : met les couleurs du thème choisi sur le squelette de démarrage
// (sinon il apparaîtrait en sombre une fraction de seconde même avec un thème clair).
try {
  var t = JSON.parse(localStorage.getItem('fiscord.boot') || 'null')
  if (t && typeof t === 'object') {
    var s = document.documentElement.style
    for (var k in t) if (/^[a-z]+$/.test(k) && typeof t[k] === 'string' && t[k].length < 40) s.setProperty('--b-' + k, t[k])
    if (t.text) {
      s.setProperty('--b-sk', 'color-mix(in srgb,' + t.text + ' 8%,transparent)')
      s.setProperty('--b-sh', 'color-mix(in srgb,' + t.text + ' 9%,transparent)')
    }
  }
} catch (e) { /* pas de thème enregistré : couleurs par défaut */ }
