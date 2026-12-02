#!/usr/bin/env bash
#
# apply-unite-fix.sh
#
# Unite nasconde i window controls delle finestre GTK4 iniettando un @import in
# testa a ~/.config/gtk-4.0/gtk.css, che applica un margin negativo per far
# collassare lo spazio. I temi GTK4 moderni (Adwaita inclusa) definiscono però
#
#     headerbar windowcontrols:not(.empty).end:dir(ltr) { margin-right: 9px }
#
# molto piu' avanti nella cascata: a parita' di peso vince l'ultima regola, il
# margin negativo di Unite viene annullato e resta lo spazio vuoto con dentro i
# pulsanti invisibili (l'opacity: 0 invece sopravvive).
#
# Questo script accoda in fondo al foglio di stile una regola equivalente a
# quella di Unite, che vincendo per posizione ripristina il collasso.
#
# Idempotente: se il blocco c'e' gia', non fa nulla.
#
# ATTENZIONE: la regola e' incondizionata, quindi va applicata solo su macchine
# dove Unite e' effettivamente configurato per nascondere i pulsanti finestra
# (hide-window-titlebars diverso da 'never'). Altrove nasconderebbe i pulsanti
# senza che nessuno li rimpiazzi in top bar.

set -euo pipefail

MARKER='=== UNITE FIX START ==='

read -r -d '' BLOCK <<'CSS' || true

/* === UNITE FIX START === */
/* Vedi apply-unite-fix.sh: recupera il margin negativo di Unite, che il tema
   annulla piu' avanti nella cascata. La variante .start resta inerte quando i
   pulsanti sono a destra, perche' li' windowcontrols ha la classe .empty. */
window headerbar windowcontrols:not(.empty).end:dir(ltr) {
  margin-right: -200px;
  margin-left: 0;
  opacity: 0;
}

window headerbar windowcontrols:not(.empty).start:dir(ltr) {
  margin-left: -200px;
  margin-right: 0;
  opacity: 0;
}
/* === UNITE FIX END === */
CSS

applied=0

for name in gtk.css gtk-dark.css; do
  src="$HOME/.config/gtk-4.0/$name"

  if [ ! -e "$src" ]; then
    echo "-- $name assente, salto"
    continue
  fi

  # Segue il symlink: cosi' la modifica finisce nel file reale del tema.
  target="$(readlink -f "$src")"

  if grep -qF "$MARKER" "$target"; then
    echo "== gia' applicato: $target"
    continue
  fi

  printf '%s\n' "$BLOCK" >> "$target"
  echo "++ applicato: $target"
  applied=1
done

if [ "$applied" -eq 1 ]; then
  touch "$HOME/.config/gtk-4.0/gtk.css"
  echo
  echo "Fatto. Riapri le finestre GTK4 per vedere il risultato."
fi
