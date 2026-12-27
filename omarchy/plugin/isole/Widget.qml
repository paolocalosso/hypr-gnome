import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// Le tre isole di Open Bar Trilands sulla barra di Omarchy, senza sostituirla.
//
// Il widget non occupa posto: risale fino alla barra che lo ospita e mette dietro
// alle sue sezioni tre fondi arrotondati, che ne seguono la larghezza. Omarchy non
// ha un'interfaccia per questo, quindi si appoggia alla forma interna di Bar.qml
// (le ModuleList con `region` e `keys`). Se un aggiornamento la cambia, le isole
// spariscono e la barra resta com'è.
BarWidget {
  id: root
  moduleName: "hypr-gnome.isole"

  implicitWidth: vertical ? barSize : 0
  implicitHeight: vertical ? 0 : barSize

  readonly property real opacita: Number(setting("opacity", 0.6))
  readonly property real distacco: Number(setting("inset", 4))
  readonly property real respiro: Number(setting("padding", 8))
  readonly property real raggio: Number(setting("radius", 30))

  property var sezioni: ({})
  property Item contenitore: null
  property var fondi: null

  function lista(item) {
    return item && item.region !== undefined && item.keys !== undefined && item.fixedEdge !== undefined
  }

  function raccogli(item, livello, trovate) {
    if (!item || !item.children) return trovate
    for (var i = 0; i < item.children.length; i++) {
      var figlio = item.children[i]
      if (lista(figlio)) {
        var regione = String(figlio.region)
        trovate[regione] = (trovate[regione] || []).concat([figlio])
      } else if (livello > 0) {
        raccogli(figlio, livello - 1, trovate)
      }
    }
    return trovate
  }

  function cerca() {
    if (contenitore) return
    for (var p = root.parent; p; p = p.parent) {
      var trovate = raccogli(p, 3, {})
      if (trovate.left && trovate.right && trovate.center) {
        contenitore = p
        sezioni = trovate
        fondi = componente.createObject(p, { z: -1 })
        return
      }
    }
  }

  // Lo spazio occupato da un gruppo di sezioni lungo la barra. Leggere x e
  // larghezza lungo la catena fa seguire ogni spostamento.
  function estensione(nomi) {
    var da = Infinity, a = -Infinity
    for (var i = 0; i < nomi.length; i++) {
      var elenco = sezioni[nomi[i]] || []
      for (var j = 0; j < elenco.length; j++) {
        var l = elenco[j]
        var lunga = vertical ? l.height : l.width
        if (!l.visible || lunga <= 0) continue
        var inizio = 0
        for (var p = l; p && p !== contenitore; p = p.parent) inizio += vertical ? p.y : p.x
        da = Math.min(da, inizio)
        a = Math.max(a, inizio + lunga)
      }
    }
    return a - da > 8 ? { da: da, lunga: a - da } : null
  }

  Component.onCompleted: Qt.callLater(cerca)
  onParentChanged: Qt.callLater(cerca)
  Component.onDestruction: if (fondi) fondi.destroy()

  component Isola: Rectangle {
    property var nomi: []
    readonly property var posto: root.estensione(nomi)
    readonly property real limite: parent ? (root.vertical ? parent.height : parent.width) : 0
    readonly property real da: posto ? Math.max(root.distacco, posto.da - root.respiro) : 0
    readonly property real fino: posto ? Math.min(limite - root.distacco, posto.da + posto.lunga + root.respiro) : 0

    visible: posto !== null
    x: root.vertical ? root.distacco : da
    y: root.vertical ? da : root.distacco
    width: root.vertical ? parent.width - root.distacco * 2 : fino - da
    height: root.vertical ? fino - da : parent.height - root.distacco * 2
    radius: Math.min(root.raggio, Math.min(width, height) / 2)
    color: Util.alpha(Commons.Color.background, root.opacita)
    border.width: 2
    border.color: Commons.Color.accent
  }

  Component {
    id: componente

    Item {
      anchors.fill: parent
      Isola { nomi: ["left"] }
      Isola { nomi: ["centerBegin", "center", "centerEnd"] }
      Isola { nomi: ["right"] }
    }
  }
}
