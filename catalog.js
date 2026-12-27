// Hypr Paper — elenco di effetti, stili e animazioni: [id, nome].
// OPR Torino — Paolo Calosso
//
// Solo dati: lo importano sia la Shell (extension.js) sia le preferenze.
// Gli id devono essere gli stessi delle <choices> dello schema.

// Comparsa del nuovo sfondo. I nomi vengono da swww/awww (grow, outer, wave,
// wipe) e da Noctalia / DankMaterialShell (strisce, nido d'ape, iride, pixel).
export const EFFECTS = [
    ['none', 'Nessuno (solo dissolvenza GNOME)'],
    ['random', 'Casuale'],
    ['fade', 'Dissolvenza'],
    ['zoom', 'Zoom (stile Hyprland)'],
    ['wipe', 'Tendina da sinistra'],
    ['center', 'Apertura dal centro'],
    ['grow', 'Cerchio che cresce'],
    ['outer', 'Cerchio che si chiude'],
    ['diagonal', 'Tendina inclinata'],
    ['wave', 'Onda'],
    ['stripes', 'Strisce alternate'],
    ['blinds', 'Veneziana'],
    ['honeycomb', 'Nido d\'ape'],
    ['iris', 'Iride (diaframma)'],
    ['ripple', 'Goccia d\'acqua'],
    ['dissolve', 'Dissolvenza a macchie'],
    ['pixelate', 'Pixel'],
];

// Effetti che usano l'angolo o il punto di partenza
export const ANGLE_EFFECTS = ['diagonal', 'wave', 'stripes', 'blinds', 'random'];
export const ORIGIN_EFFECTS = ['grow', 'outer', 'honeycomb', 'iris', 'ripple', 'random'];

export const ORIGINS = [
    ['center', 'Centro'],
    ['cursor', 'Puntatore del mouse'],
    ['random', 'Punto a caso'],
    ['top-left', 'In alto a sinistra'],
    ['top-right', 'In alto a destra'],
    ['bottom-left', 'In basso a sinistra'],
    ['bottom-right', 'In basso a destra'],
];

// Dove stanno le anteprime
export const MODES = [
    ['window', 'Nel riquadro'],
    ['fullscreen', 'A tutto schermo'],
];

// Disposizione delle anteprime nel picker
export const LAYOUTS = [
    ['carousel', 'Carosello'],
    ['slices', 'Fette inclinate'],
    ['coverflow', 'Coverflow 3D'],
    ['grid', 'Griglia'],
    ['hexagon', 'Esagoni'],
];

// Apertura e chiusura del riquadro
export const PANEL_ANIMATIONS = [
    ['auto', 'Automatica (Hypr Motion, se attiva)'],
    ['popin', 'Popin'],
    ['slide-up', 'Scorre dal basso'],
    ['slide-down', 'Scorre dall\'alto'],
    ['gnomed', 'Gnomed (si apre in verticale)'],
    ['unroll', 'Srotola (si apre in orizzontale)'],
    ['fade', 'Dissolvenza'],
];

// Entrata delle anteprime all'apertura
export const THUMB_ANIMATIONS = [
    ['none', 'Nessuna'],
    ['cascade', 'Cascata dal basso'],
    ['drop', 'Caduta con rimbalzo'],
    ['spread', 'Ventaglio dal centro'],
    ['fade', 'Dissolvenza a catena'],
];

export const nameOf = (list, id) => list.find(e => e[0] === id)?.[1] ?? id;
