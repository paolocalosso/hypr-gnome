import QtQuick
import Quickshell
import Quickshell.Services.Mpris
import "Testi.js" as Testi

// Lo stato è qui, uno solo per tutti i monitor; i widget lo mostrano.
Item {
  id: root

  property var shell: null

  // ── Timer ──────────────────────────────────────────────────────────────────
  property int minutiLavoro: 25
  property int minutiPausa: 5
  property bool pausa: false
  property bool attivo: false
  property bool iniziato: false
  property real fine: 0
  property real restante: minutiLavoro * 60
  readonly property real durata: (pausa ? minutiPausa : minutiLavoro) * 60

  onDurataChanged: if (!iniziato) restante = durata

  function avviaFerma() {
    if (attivo) {
      restante = Math.max(0, (fine - Date.now()) / 1000)
      attivo = false
    } else {
      fine = Date.now() + restante * 1000
      iniziato = true
      attivo = true
    }
  }

  function azzera() {
    attivo = false
    iniziato = false
    pausa = false
    restante = durata
  }

  // Passa all'altra fase, ferma: parte quando lo dici tu.
  function salta() {
    attivo = false
    iniziato = false
    pausa = !pausa
    restante = durata
  }

  Timer {
    interval: 1000
    running: root.attivo
    repeat: true
    onTriggered: {
      root.restante = Math.max(0, (root.fine - Date.now()) / 1000)
      if (root.restante > 0) return
      var eraPausa = root.pausa
      root.salta()
      Quickshell.execDetached(["omarchy-notification-send", "--app-name", "Isle", "-g", "󰔛",
        eraPausa ? "Pausa finita" : "Tempo di una pausa",
        eraPausa ? "Si riparte: " + root.minutiLavoro + " minuti" : root.minutiPausa + " minuti"])
    }
  }

  // ── Testi ──────────────────────────────────────────────────────────────────
  readonly property var brano: {
    var lettori = Mpris.players ? Mpris.players.values : []
    var scelto = null
    for (var i = 0; i < lettori.length; i++) {
      if (!lettori[i].trackTitle) continue
      if (lettori[i].isPlaying) return lettori[i]
      if (!scelto) scelto = lettori[i]
    }
    return scelto
  }
  readonly property string chiave: brano ? brano.trackTitle + "\n" + (brano.trackArtist || "") : ""
  property string cercato: ""
  property string esito: ""
  property var righe: []

  // Titolo, artista e durata vanno a lrclib.net: solo quando il riquadro è
  // aperto, e una volta per brano.
  function cercaTesto() {
    if (chiave === "" || chiave === cercato) return
    var questo = chiave
    cercato = questo
    righe = []
    esito = "Cerco il testo…"
    var q = "track_name=" + encodeURIComponent(brano.trackTitle)
      + "&artist_name=" + encodeURIComponent(brano.trackArtist || "")
    if (brano.trackAlbum) q += "&album_name=" + encodeURIComponent(brano.trackAlbum)
    if (brano.lengthSupported && brano.length > 0) q += "&duration=" + Math.round(brano.length)
    var x = new XMLHttpRequest()
    x.onreadystatechange = function() {
      if (x.readyState !== XMLHttpRequest.DONE || root.cercato !== questo) return
      if (x.status === 200) {
        try { root.righe = Testi.leggi(JSON.parse(x.responseText).syncedLyrics) } catch (e) { }
      }
      root.esito = root.righe.length > 0 ? "" : x.status === 200 || x.status === 404
        ? "Nessun testo per questo brano" : "Testi non raggiungibili"
      // senza rete si riprova alla prossima apertura
      if (x.status !== 200 && x.status !== 404) root.cercato = ""
    }
    x.open("GET", "https://lrclib.net/api/get?" + q)
    x.send()
  }
}
