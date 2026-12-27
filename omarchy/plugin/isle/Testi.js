.pragma library

// Righe di un LRC: [{ t: secondi, testo }], in ordine.
function leggi(lrc) {
  var righe = []
  String(lrc || "").split("\n").forEach(function(riga) {
    var tempi = [], m, segno = /\[(\d+):(\d+(?:\.\d+)?)\]/g, fine = 0
    while ((m = segno.exec(riga)) !== null && m.index === fine) {
      tempi.push(Number(m[1]) * 60 + Number(m[2]))
      fine = segno.lastIndex
    }
    var testo = riga.slice(fine).trim()
    tempi.forEach(function(t) { righe.push({ t: t, testo: testo }) })
  })
  return righe.sort(function(a, b) { return a.t - b.t })
}

// L'indice della riga che si sta cantando, -1 prima della prima.
function corrente(righe, secondi) {
  var i = -1
  while (i + 1 < righe.length && righe[i + 1].t <= secondi) i++
  return i
}

function orologio(secondi) {
  var s = Math.max(0, Math.ceil(secondi)), m = Math.floor(s / 60)
  return (m < 10 ? "0" : "") + m + ":" + (s % 60 < 10 ? "0" : "") + (s % 60)
}

function minuti(valore, predefinito) {
  var n = Math.round(Number(valore))
  return isFinite(n) && n >= 1 && n <= 180 ? n : predefinito
}
