import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Testi.js" as Testi

// Nella barra: un'icona, o il tempo che resta. Clic: riquadro con timer e testo
// della canzone; clic centrale: avvia o ferma. I comandi della musica sono già
// nel widget "Media" di Omarchy.
BarWidget {
  id: root
  moduleName: "hypr-gnome.isle"

  readonly property var servizio: bar && bar.shell ? bar.shell.serviceFor("hypr-gnome.isle") : null
  readonly property bool inCorso: !!servizio && servizio.iniziato
  readonly property string tempo: servizio ? Testi.orologio(servizio.restante) : ""
  readonly property bool conTesti: setting("lyrics", true) !== false
  property bool aperto: false

  function close() { aperto = false }

  function porta() {
    if (!servizio) return
    servizio.minutiLavoro = Testi.minuti(setting("focusMinutes", 25), 25)
    servizio.minutiPausa = Testi.minuti(setting("breakMinutes", 5), 5)
  }
  onServizioChanged: porta()
  onSettingsChanged: porta()

  function cerca() { if (aperto && conTesti && servizio) servizio.cercaTesto() }
  onApertoChanged: cerca()
  Connections {
    target: root.servizio
    function onChiaveChanged() { root.cerca() }
  }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  ShellIpc {
    target: "hypr-gnome.isle"
    function toggle(): void { root.aperto = !root.aperto }
    function startStop(): void { if (root.servizio) root.servizio.avviaFerma() }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.inCorso && !root.vertical ? (root.servizio?.pausa ? "󰛊 " : "󰔛 ") + root.tempo : "󰔛"
    tooltipText: root.inCorso ? (root.servizio?.pausa ? "Pausa: " : "Lavoro: ") + root.tempo : "Timer e testi"
    onPressed: function(b) {
      if (b === Qt.MiddleButton) { if (root.servizio) root.servizio.avviaFerma() }
      else root.aperto = !root.aperto
    }
  }

  PopupCard {
    id: scheda
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.aperto
    contentWidth: scheda.fittedContentWidth(Style.space(340))
    contentHeight: scheda.fittedContentHeight(colonna.implicitHeight)

    component Scritta: Text {
      textFormat: Text.PlainText
      color: root.bar.foreground
      font.family: root.bar.fontFamily
      font.pixelSize: Style.font.body
      width: colonna.width
      horizontalAlignment: Text.AlignHCenter
      elide: Text.ElideRight
    }

    Column {
      id: colonna
      anchors.fill: parent
      spacing: Style.space(10)

      Scritta {
        text: root.servizio && root.servizio.pausa ? "Pausa" : "Lavoro"
        font.pixelSize: Style.font.bodySmall
        opacity: 0.7
      }
      Scritta {
        text: root.tempo
        font.pixelSize: Style.font.displayLarge
        font.bold: true
      }
      Rectangle {
        width: parent.width
        height: Style.space(4)
        radius: height / 2
        color: Util.alpha(root.bar.foreground, 0.15)
        Rectangle {
          height: parent.height
          radius: parent.radius
          color: Commons.Color.accent
          width: root.servizio && root.servizio.durata > 0
            ? parent.width * Math.max(0, Math.min(1, 1 - root.servizio.restante / root.servizio.durata)) : 0
        }
      }
      Row {
        anchors.horizontalCenter: parent.horizontalCenter
        spacing: Style.space(6)
        Button {
          iconText: "󰑓"
          text: "Azzera"
          foreground: root.bar.foreground
          onClicked: if (root.servizio) root.servizio.azzera()
        }
        Button {
          iconText: root.servizio && root.servizio.attivo ? "󰏤" : "󰐊"
          text: root.servizio && root.servizio.attivo ? "Ferma" : "Avvia"
          foreground: root.bar.foreground
          selected: true
          onClicked: if (root.servizio) root.servizio.avviaFerma()
        }
        Button {
          iconText: "󰒭"
          text: root.servizio && root.servizio.pausa ? "Lavoro" : "Pausa"
          foreground: root.bar.foreground
          onClicked: if (root.servizio) root.servizio.salta()
        }
      }

      PanelSeparator {
        visible: testi.visible
        foreground: root.bar.foreground
      }

      Column {
        id: testi
        width: parent.width
        spacing: Style.space(6)
        visible: root.conTesti && !!root.servizio && root.servizio.chiave !== ""

        property int riga: -1
        readonly property var righe: root.servizio ? root.servizio.righe : []
        function testo(i) { return i >= 0 && i < righe.length ? righe[i].testo || "♪" : "" }
        function segna() {
          var b = root.servizio ? root.servizio.brano : null
          riga = b ? Testi.corrente(righe, b.position) : -1
        }
        onRigheChanged: segna()

        Timer {
          interval: 300
          repeat: true
          triggeredOnStart: true
          running: root.aperto && testi.visible && testi.righe.length > 0
          onTriggered: testi.segna()
        }

        Scritta {
          text: root.servizio && root.servizio.brano ? root.servizio.brano.trackTitle
            + (root.servizio.brano.trackArtist ? "  ·  " + root.servizio.brano.trackArtist : "") : ""
          font.pixelSize: Style.font.bodySmall
          opacity: 0.7
        }
        Scritta {
          visible: testi.righe.length === 0
          text: root.servizio ? root.servizio.esito : ""
        }
        Repeater {
          model: testi.righe.length > 0 ? 3 : 0
          Scritta {
            required property int index
            text: testi.testo(testi.riga + index - 1)
            opacity: index === 1 ? 1 : 0.45
            font.bold: index === 1
            wrapMode: Text.WordWrap
            maximumLineCount: 2
          }
        }
      }
    }
  }
}
