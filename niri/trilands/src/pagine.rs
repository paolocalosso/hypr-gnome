//! Ciò che si apre sotto la barra: le pagine di Isle e i menù delle app.

pub mod comandi;

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use cairo::Context;
use chrono::{Datelike, Local, Locale, NaiveDate};

use crate::bus::VoceMenu;
use crate::disegno::{Rett, colora, sagoma};
use crate::icone::{self, Pixel};
use crate::isle::{self, Isle};
use crate::polkit::{Accesso, Segreto};
use crate::rapide::Rapide;
use crate::sistema::{Batteria, Volume};
use crate::stile::{Colore, Stile};
use comandi::{Cursore, Potere, RapideAperte, Sezione, Tasto};

/// Come in Isle: pagine alte 150, sotto le linguette.
const LARGA: f64 = 560.0;
const PAD: f64 = 20.0;
const CIMA: f64 = 52.0;
const PAGINA: f64 = 150.0;
const RIGA_MENU: f64 = 30.0;
const RIGA_SEP: f64 = 9.0;
const PAD_MENU: f64 = 8.0;

const VERDE: Colore = (0.722, 0.733, 0.149); // il verde di Gruvbox: le pause

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Pagina {
    Musica,
    Timer,
    Promemoria,
    Calendario,
}

impl Pagina {
    pub const TUTTE: [Self; 4] = [Self::Musica, Self::Timer, Self::Promemoria, Self::Calendario];

    fn nome(self) -> &'static str {
        match self {
            Self::Musica => "Musica",
            Self::Timer => "Timer",
            Self::Promemoria => "Promemoria",
            Self::Calendario => "Calendario",
        }
    }

    pub fn accanto(self, passi: i32) -> Self {
        let n = Self::TUTTE.len() as i32;
        let i = Self::TUTTE.iter().position(|p| *p == self).unwrap_or(0) as i32;
        Self::TUTTE[(i + passi).rem_euclid(n) as usize]
    }
}

/// Cosa fa un punto del pannello quando ci si clicca.
#[derive(Clone, PartialEq, Debug)]
pub enum Gesto {
    Pagina(Pagina),
    /// Metodo di Media1 o Pomodoro1, senza argomenti.
    Musica(&'static str),
    Timer(&'static str),
    /// Il punto cliccato nella barra dà la posizione.
    Cerca,
    Minuti(&'static str, i64),
    Completa(u64, bool),
    TogliCompito(u64),
    TogliEvento(u64),
    Mese(i32),
    Giorno(NaiveDate),
    Voce(i32),
    Sottomenu(i32),
    // impostazioni rapide
    Sezione(Sezione),
    Tasto(Tasto),
    Cursore(Cursore),
    Muto,
    Rete(String),
    Dispositivo(String),
    Uscita(u32),
    Potere(Potere),
    // moduli con una password
    Conferma,
    Annulla,
    Utente,
}

/// Ciò che le pagine mostrano e che non dipende dal pannello.
#[derive(Clone, Copy)]
pub struct Dati<'a> {
    pub isle: &'a Isle,
    pub rapide: &'a Rapide,
    pub volume: Option<Volume>,
    pub batteria: Option<Batteria>,
}

pub struct MenuAperto {
    pub chiave: String,
    pub voci: Vec<VoceMenu>,
    pub espansi: HashSet<i32>,
}

pub struct IsleAperta {
    pub pagina: Pagina,
    pub testo: String,
    pub giorno: NaiveDate,
    pub lingua: Locale,
}

pub enum Contenuto {
    Menu(MenuAperto),
    Isle(IsleAperta),
    Rapide(RapideAperte),
    Password(Box<Accesso>),
}

#[derive(Default)]
pub struct Esito {
    pub zone: Vec<(Rett, Gesto)>,
    /// Quanto si può scorrere la lista mostrata.
    pub scorri_max: f64,
}

struct Tela<'a> {
    cr: &'a Context,
    st: &'a Stile,
    sopra: Option<&'a Gesto>,
    /// Origine del contenuto nella superficie.
    ox: f64,
    oy: f64,
    esito: Esito,
}

type R = Result<(), cairo::Error>;

fn r(x: f64, y: f64, w: f64, h: f64) -> Rett {
    Rett { x, y, w, h }
}

fn layout(cr: &Context, st: &Stile, s: &str, px: f64, peso: pango::Weight) -> pango::Layout {
    let l = pangocairo::functions::create_layout(cr);
    let mut f = pango::FontDescription::from_string(&st.font);
    f.set_weight(peso);
    f.set_absolute_size(px * f64::from(pango::SCALE));
    l.set_font_description(Some(&f));
    let attr = pango::AttrList::new();
    attr.insert(pango::AttrFontFeatures::new("tnum"));
    l.set_attributes(Some(&attr));
    l.set_single_paragraph_mode(true);
    l.set_text(s);
    l
}

const NORMALE: pango::Weight = pango::Weight::Medium;
const FORTE: pango::Weight = pango::Weight::Semibold;

/// Le icone originali di Isle.
fn svg(nome: &str) -> &'static [u8] {
    macro_rules! isle {
        ($n:literal) => {
            include_bytes!(concat!("../../../extensions/isle/gnome-extension/icons/isle-", $n, ".svg"))
        };
    }
    match nome {
        "musica" => isle!("music"),
        "timer" => isle!("timer"),
        "promemoria" => isle!("tasks"),
        "calendario" => isle!("calendar"),
        "play" => isle!("play-symbolic"),
        "pausa" => isle!("pause-symbolic"),
        "indietro" => isle!("backward-symbolic"),
        "avanti" => isle!("forward-symbolic"),
        "azzera" => isle!("reset"),
        "piu" => isle!("plus-symbolic"),
        "meno" => isle!("minus-symbolic"),
        "chiudi" => isle!("close-symbolic"),
        "spunta" => isle!("check-symbolic"),
        "sinistra" => isle!("chevron-left-symbolic"),
        "destra" => isle!("chevron-right-symbolic"),
        "giu" => isle!("chevron-down-symbolic"),
        "wifi" => isle!("wifi-symbolic"),
        "wifi-spento" => isle!("wifi-off-symbolic"),
        "bluetooth" => isle!("bluetooth-symbolic"),
        "bluetooth-spento" => isle!("bluetooth-off-symbolic"),
        "potenza" => isle!("gauge"),
        "campana" => isle!("bell"),
        "luna" => isle!("moon"),
        "sole" => isle!("sun-symbolic"),
        "microfono" => isle!("mic-symbolic"),
        "microfono-muto" => isle!("mic-off-symbolic"),
        "volume" => isle!("speaker-2-symbolic"),
        "muto" => isle!("speaker-off-symbolic"),
        "cassa" => isle!("speaker-device-symbolic"),
        "lucchetto" => isle!("lock-symbolic"),
        "spegni" => include_bytes!("../icone/power.svg"),
        "esci" => include_bytes!("../icone/esci.svg"),
        _ => isle!("info-symbolic"),
    }
}

/// Disegna un'icona di Isle come sagoma, col colore già scelto in `cr`.
pub fn icona_isle(cr: &Context, nome: &'static str, x: f64, y: f64, lato: f64) -> R {
    thread_local! {
        static PRONTE: RefCell<HashMap<(&'static str, u32), Option<cairo::ImageSurface>>> = RefCell::default();
    }
    let px = (lato * 2.0).round() as u32;
    let s = PRONTE.with_borrow_mut(|m| {
        m.entry((nome, px)).or_insert_with(|| icone::da_svg(svg(nome), px)?.superficie().ok()).clone()
    });
    let Some(s) = s else { return Ok(()) };
    cr.save()?;
    cr.translate(x, y);
    cr.scale(0.5, 0.5);
    cr.mask_surface(&s, 0.0, 0.0)?;
    cr.restore()
}

/// Un'immagine ritagliata a quadrato con gli angoli tondi.
pub fn figura(cr: &Context, p: &Pixel, q: Rett, raggio: f64) -> R {
    let s = p.superficie()?;
    let (w, h) = (f64::from(p.w), f64::from(p.h));
    let k = if raggio > 0.0 { (q.w / w).max(q.h / h) } else { (q.w / w).min(q.h / h) };
    cr.save()?;
    if raggio > 0.0 {
        sagoma(cr, q, [raggio; 4]);
        cr.clip();
    }
    cr.translate(q.x + (q.w - w * k) / 2.0, q.y + (q.h - h * k) / 2.0);
    cr.scale(k, k);
    cr.set_source_surface(&s, 0.0, 0.0)?;
    cr.source().set_filter(cairo::Filter::Good);
    cr.paint()?;
    cr.restore()
}

/// L'anello del timer.
pub fn anello(cr: &Context, st: &Stile, c: (f64, f64), raggio: f64, spesso: f64, frazione: f64, pausa: bool) -> R {
    cr.set_line_width(spesso);
    cr.set_line_cap(cairo::LineCap::Round);
    cr.new_path();
    cr.arc(c.0, c.1, raggio, 0.0, 2.0 * PI);
    colora(cr, st.testo, 0.16);
    cr.stroke()?;
    if frazione > 0.0 {
        cr.arc(c.0, c.1, raggio, -PI / 2.0, -PI / 2.0 + 2.0 * PI * frazione);
        colora(cr, if pausa { VERDE } else { st.accento }, 1.0);
        cr.stroke()?;
    }
    Ok(())
}

/// Testo leggibile sopra un colore pieno.
fn sopra_colore((r, g, b): Colore) -> Colore {
    if 0.299 * r + 0.587 * g + 0.114 * b > 0.5 { (0.09, 0.1, 0.1) } else { (1.0, 1.0, 1.0) }
}

/// Le voci visibili, con i sottomenù aperti sotto la loro voce.
fn righe_menu<'a>(voci: &'a [VoceMenu], aperti: &HashSet<i32>, livello: u32, v: &mut Vec<(u32, &'a VoceMenu)>) {
    for x in voci {
        v.push((livello, x));
        if let Some(s) = x.sottomenu.as_ref().filter(|_| aperti.contains(&x.id)) {
            righe_menu(s, aperti, livello + 1, v);
        }
    }
}

impl Contenuto {
    /// Larghezza e altezza da aperto.
    pub fn misura(&self, st: &Stile, d: &Dati) -> (f64, f64) {
        let Ok(s) = cairo::ImageSurface::create(cairo::Format::A8, 1, 1) else { return (240.0, 100.0) };
        let Ok(cr) = Context::new(&s) else { return (240.0, 100.0) };
        let m = match self {
            Self::Menu(m) => m,
            Self::Isle(_) => return (LARGA, CIMA + PAGINA + PAD),
            Self::Rapide(a) => return a.misura(d),
            Self::Password(a) => return comandi::misura_password(&cr, st, a),
        };
        // la larghezza conta anche le voci chiuse: aprendole il menù non si allarga
        let mut tutte = Vec::new();
        fn ogni(v: &[VoceMenu], s: &mut HashSet<i32>) {
            for x in v {
                if let Some(d) = &x.sottomenu {
                    s.insert(x.id);
                    ogni(d, s);
                }
            }
        }
        let mut ids = HashSet::new();
        ogni(&m.voci, &mut ids);
        righe_menu(&m.voci, &ids, 0, &mut tutte);
        let w = tutte
            .iter()
            .map(|(l, v)| 16.0 * f64::from(*l) + f64::from(layout(&cr, st, &v.testo, 13.0, NORMALE).pixel_size().0))
            .fold(0.0, f64::max);
        let mut righe = Vec::new();
        righe_menu(&m.voci, &m.espansi, 0, &mut righe);
        let h: f64 = righe.iter().map(|(_, v)| if v.separatore { RIGA_SEP } else { RIGA_MENU }).sum();
        ((w + 2.0 * PAD_MENU + 62.0).clamp(180.0, 380.0).ceil(), h.max(RIGA_MENU) + 2.0 * PAD_MENU)
    }

    pub fn raggio(&self) -> f64 {
        if matches!(self, Self::Menu(_)) { 18.0 } else { 28.0 }
    }

    /// Si sta scrivendo una password.
    pub fn segreto(&mut self) -> Option<&mut Segreto> {
        match self {
            Self::Rapide(a) => a.password.as_mut().map(|(_, s)| s),
            Self::Password(a) => Some(&mut a.segreto),
            _ => None,
        }
    }

    /// Un campo di testo è a schermo.
    pub fn scrive(&mut self) -> Option<&mut String> {
        match self {
            Self::Isle(i) if matches!(i.pagina, Pagina::Promemoria | Pagina::Calendario) => Some(&mut i.testo),
            _ => None,
        }
    }
}

pub struct Quadro<'a> {
    /// La sagoma in questo istante e la misura da aperto.
    pub forma: Rett,
    pub misura: (f64, f64),
    pub alfa: f64,
    pub scorri: f64,
    pub sopra: Option<&'a Gesto>,
}

pub fn disegna(cr: &Context, q: &Quadro, c: &Contenuto, d: &Dati, st: &Stile) -> Result<Esito, cairo::Error> {
    let f = q.forma;
    let raggi = [c.raggio().min(f.h / 2.0).min(f.w / 2.0); 4];
    sagoma(cr, f, raggi);
    // sotto c'è testo fitto: un po' più pieno della barra
    colora(cr, st.sfondo, st.sfondo_alfa.max(0.78));
    cr.fill()?;

    let mut t = Tela {
        cr,
        st,
        sopra: q.sopra,
        ox: (f.x + (f.w - q.misura.0) / 2.0).round(),
        oy: f.y,
        esito: Esito::default(),
    };
    cr.save()?;
    sagoma(cr, f, raggi);
    cr.clip();
    cr.push_group();
    cr.translate(t.ox, t.oy);
    match c {
        Contenuto::Menu(m) => t.menu(m, q.misura.0, f.h, q.scorri)?,
        Contenuto::Isle(i) => t.isle(i, d.isle, q.scorri)?,
        Contenuto::Rapide(a) => t.rapide(a, d, q.misura.1, q.scorri)?,
        Contenuto::Password(a) => t.password(a, q.misura.1)?,
    }
    cr.pop_group_to_source()?;
    cr.paint_with_alpha(q.alfa.clamp(0.0, 1.0))?;
    cr.restore()?;

    let b = st.bordo;
    if b > 0.0 && f.h > 2.0 * b {
        let m = b / 2.0;
        sagoma(cr, r(f.x + m, f.y + m, f.w - b, f.h - b), raggi.map(|x| (x - m).max(0.0)));
        colora(cr, st.accento, 1.0);
        cr.set_line_width(b);
        cr.stroke()?;
    }
    Ok(t.esito)
}

impl Tela<'_> {
    fn zona(&mut self, z: Rett, g: Gesto) {
        self.esito.zone.push((r(z.x + self.ox, z.y + self.oy, z.w, z.h), g));
    }

    fn su(&self, g: &Gesto) -> bool {
        self.sopra == Some(g)
    }

    /// Riempie una sagoma tonda.
    fn pillola(&self, z: Rett, raggio: f64, c: Colore, a: f64) -> R {
        sagoma(self.cr, z, [raggio.min(z.h / 2.0).min(z.w / 2.0); 4]);
        colora(self.cr, c, a);
        self.cr.fill()
    }

    /// Scrive `s` centrato in altezza su `cy`; restituisce la larghezza.
    /// `lato`: 0 da x, 0.5 centrato in x, 1 fino a x.
    #[allow(clippy::too_many_arguments)]
    fn testo(&self, s: &str, x: f64, cy: f64, px: f64, peso: pango::Weight, c: (Colore, f64), max: f64, lato: f64) -> f64 {
        let l = layout(self.cr, self.st, s, px, peso);
        if f64::from(l.pixel_size().0) > max {
            l.set_ellipsize(pango::EllipsizeMode::End);
            l.set_width((max.max(1.0) * f64::from(pango::SCALE)) as i32);
        }
        let (w, h) = l.pixel_size();
        self.cr.move_to(x - f64::from(w) * lato, (cy - f64::from(h) / 2.0).round());
        colora(self.cr, c.0, c.1);
        pangocairo::functions::show_layout(self.cr, &l);
        f64::from(w)
    }

    fn icona(&self, nome: &'static str, cx: f64, cy: f64, lato: f64, c: (Colore, f64)) -> R {
        colora(self.cr, c.0, c.1);
        icona_isle(self.cr, nome, cx - lato / 2.0, cy - lato / 2.0, lato)
    }

    /// Un pulsante tondo; spento (`None`) si vede appena e non risponde.
    #[allow(clippy::too_many_arguments)]
    fn tondo(&mut self, nome: &'static str, cx: f64, cy: f64, raggio: f64, lato: f64, fondo: f64, g: Option<Gesto>) -> R {
        let z = r(cx - raggio, cy - raggio, 2.0 * raggio, 2.0 * raggio);
        let su = g.as_ref().is_some_and(|g| self.su(g));
        self.pillola(z, raggio, self.st.testo, fondo + if su { 0.12 } else { 0.0 })?;
        self.icona(nome, cx, cy, lato, (self.st.testo, if g.is_some() { 0.95 } else { 0.25 }))?;
        if let Some(g) = g {
            self.zona(z, g);
        }
        Ok(())
    }

    fn vuoto(&self, icona: &'static str, titolo: &str, sotto: &str) -> R {
        let (cx, cy) = (LARGA / 2.0, CIMA + PAGINA / 2.0);
        self.icona(icona, cx, cy - 28.0, 26.0, (self.st.testo, 0.4))?;
        self.testo(titolo, cx, cy + 6.0, 14.0, FORTE, (self.st.testo, 0.85), LARGA - 80.0, 0.5);
        self.testo(sotto, cx, cy + 27.0, 12.0, NORMALE, (self.st.testo, 0.55), LARGA - 80.0, 0.5);
        Ok(())
    }

    fn campo(&self, z: Rett, icona: &'static str, testo: &str, invito: &str) -> R {
        self.pillola(z, z.h, self.st.testo, 0.09)?;
        let cy = z.y + z.h / 2.0;
        self.icona(icona, z.x + 17.0, cy, 12.0, (self.st.testo, 0.55))?;
        let (x, max) = (z.x + 31.0, z.w - 46.0);
        if testo.is_empty() {
            self.testo(invito, x, cy, 13.0, NORMALE, (self.st.testo, 0.45), max, 0.0);
            return Ok(());
        }
        // si vede sempre la fine, dove si scrive
        let l = layout(self.cr, self.st, testo, 13.0, NORMALE);
        let (w, h) = (f64::from(l.pixel_size().0), f64::from(l.pixel_size().1));
        let da = x - (w - max).max(0.0);
        self.cr.save()?;
        self.cr.rectangle(x, z.y, max + 3.0, z.h);
        self.cr.clip();
        self.cr.move_to(da, (cy - h / 2.0).round());
        colora(self.cr, self.st.testo, 1.0);
        pangocairo::functions::show_layout(self.cr, &l);
        colora(self.cr, self.st.accento, 1.0);
        self.cr.rectangle((da + w + 1.0).round(), cy - 8.0, 1.5, 16.0);
        self.cr.fill()?;
        self.cr.restore()
    }

    /// Una lista che scorre dentro `area`; `riga` disegna l'elemento i alla y data.
    fn lista(&mut self, area: Rett, alta: f64, n: usize, scorri: f64, mut riga: impl FnMut(&mut Self, usize, f64) -> R) -> R {
        self.esito.scorri_max = (alta * n as f64 - area.h).max(0.0);
        let scorri = scorri.clamp(0.0, self.esito.scorri_max);
        self.cr.save()?;
        self.cr.rectangle(area.x, area.y, area.w, area.h);
        self.cr.clip();
        let prima = self.esito.zone.len();
        for i in 0..n {
            let y = area.y + alta * i as f64 - scorri;
            if y + alta > area.y && y < area.y + area.h {
                riga(self, i, y)?;
            }
        }
        // le zone delle righe tagliate finiscono con l'area
        let (alto, basso) = (area.y + self.oy, area.y + area.h + self.oy);
        for (z, _) in &mut self.esito.zone[prima..] {
            let fine = (z.y + z.h).min(basso);
            z.y = z.y.max(alto);
            z.h = (fine - z.y).max(0.0);
        }
        self.cr.restore()
    }

    // ── Isle ────────────────────────────────────────────────────────────────

    fn isle(&mut self, p: &IsleAperta, isle: &Isle, scorri: f64) -> R {
        self.linguette(p)?;
        if !isle.attivo {
            return self.vuoto("info", "Il servizio di Isle non è attivo", "Lo installa niri/install.sh");
        }
        match p.pagina {
            Pagina::Musica => self.musica(isle),
            Pagina::Timer => self.timer(isle),
            Pagina::Promemoria => self.promemoria(p, isle, scorri),
            Pagina::Calendario => self.calendario(p, isle, scorri),
        }
    }

    fn linguette(&mut self, p: &IsleAperta) -> R {
        let cy = 28.0;
        let mut x = PAD - 6.0;
        for pg in Pagina::TUTTE {
            let g = Gesto::Pagina(pg);
            let aperta = pg == p.pagina;
            let nome = match pg {
                Pagina::Musica => "musica",
                Pagina::Timer => "timer",
                Pagina::Promemoria => "promemoria",
                Pagina::Calendario => "calendario",
            };
            let l = layout(self.cr, self.st, pg.nome(), 13.0, FORTE);
            let w = 36.0 + if aperta { f64::from(l.pixel_size().0) + 6.0 } else { 0.0 };
            let z = r(x, cy - 13.0, w, 26.0);
            let a = if aperta { 0.13 } else if self.su(&g) { 0.07 } else { 0.0 };
            self.pillola(z, 13.0, self.st.testo, a)?;
            self.icona(nome, x + 18.0, cy, 16.0, (self.st.testo, if aperta { 1.0 } else { 0.6 }))?;
            if aperta {
                self.testo(pg.nome(), x + 32.0, cy, 13.0, FORTE, (self.st.testo, 1.0), 200.0, 0.0);
            }
            self.zona(z, g);
            x += w + 2.0;
        }
        let ora = Local::now();
        let w = self.testo(&ora.format("%H:%M").to_string(), LARGA - PAD, cy, 13.0, FORTE, (self.st.testo, 1.0), 80.0, 1.0);
        let data = ora.format_localized("%a %-d %b", p.lingua).to_string();
        self.testo(&data, LARGA - PAD - w - 8.0, cy, 13.0, NORMALE, (self.st.testo, 0.8), 120.0, 1.0);
        Ok(())
    }

    fn musica(&mut self, isle: &Isle) -> R {
        let m = &isle.musica;
        if !m.available {
            return self.vuoto("musica", "Nessuna musica", "Avvia un brano e lo ritrovi qui");
        }
        let (y0, lato) = (CIMA, 116.0);
        let q = r(PAD, y0 + 12.0, lato, lato);
        if let Some(c) = &isle.copertina {
            figura(self.cr, c, q, 16.0)?;
        } else {
            self.pillola(q, 16.0, self.st.testo, 0.1)?;
            self.icona("musica", q.x + lato / 2.0, q.y + lato / 2.0, 34.0, (self.st.testo, 0.4))?;
        }
        let x = PAD + lato + 20.0;
        let w = LARGA - PAD - x;
        let titolo = if m.title.is_empty() { &m.identity } else { &m.title };
        self.testo(titolo, x, y0 + 20.0, 17.0, FORTE, (self.st.testo, 1.0), w, 0.0);
        self.testo(&m.artist, x, y0 + 42.0, 13.0, NORMALE, (self.st.testo, 0.6), w, 0.0);
        let pos = m.posizione_us(isle::adesso_ms());
        if let Some(t) = isle.testi.riga(pos) {
            self.testo(t, x, y0 + 63.0, 13.0, FORTE, (self.st.accento, 1.0), w, 0.0);
        }

        let cy = y0 + 86.0;
        let barra = r(x + 44.0, cy - 2.5, w - 92.0, 5.0);
        self.testo(&isle::durata(pos / 1_000_000), x, cy, 12.0, NORMALE, (self.st.testo, 0.65), 44.0, 0.0);
        self.pillola(barra, 3.0, self.st.testo, 0.18)?;
        if m.length_us > 0 {
            let resta = format!("−{}", isle::durata((m.length_us - pos) / 1_000_000));
            self.testo(&resta, x + w, cy, 12.0, NORMALE, (self.st.testo, 0.65), 48.0, 1.0);
            let k = pos as f64 / m.length_us as f64;
            if k > 0.0 {
                self.pillola(r(barra.x, barra.y, (barra.w * k).max(5.0), 5.0), 3.0, self.st.accento, 1.0)?;
            }
            if m.can_seek {
                if self.su(&Gesto::Cerca) {
                    self.pillola(r(barra.x + barra.w * k - 6.0, cy - 6.0, 12.0, 12.0), 6.0, self.st.testo, 1.0)?;
                }
                self.zona(r(barra.x, cy - 9.0, barra.w, 18.0), Gesto::Cerca);
            }
        }

        let (cx, cy) = (x + w / 2.0, y0 + 120.0);
        let se = |si: bool, g| si.then_some(Gesto::Musica(g));
        self.tondo("indietro", cx - 52.0, cy, 16.0, 18.0, 0.0, se(m.can_go_previous, "Previous"))?;
        let simbolo = if isle.suona() { "pausa" } else { "play" };
        self.tondo(simbolo, cx, cy, 19.0, 22.0, 0.0, se(m.can_play_pause, "PlayPause"))?;
        self.tondo("avanti", cx + 52.0, cy, 16.0, 18.0, 0.0, se(m.can_go_next, "Next"))
    }

    fn timer(&mut self, isle: &Isle) -> R {
        let t = &isle.timer;
        let adesso = isle::adesso_ms();
        let pausa = t.phase.ends_with("break");
        let c = (PAD + 66.0, CIMA + 70.0);
        let frazione = if isle.timer_vivo() { t.frazione(adesso) } else { 0.0 };
        anello(self.cr, self.st, c, 52.0, 5.0, frazione, pausa)?;
        self.testo(&isle::alla_rovescia(t.restano_ms(adesso)), c.0, c.1 - 6.0, 24.0, FORTE, (self.st.testo, 1.0), 96.0, 0.5);
        let fase = match t.phase.as_str() {
            "short_break" => "Pausa",
            "long_break" => "Pausa lunga",
            _ => "Lavoro",
        };
        self.testo(fase, c.0, c.1 + 17.0, 12.0, NORMALE, (self.st.testo, 0.6), 90.0, 0.5);

        // le durate si cambiano solo a timer fermo
        let libero = !isle.timer_vivo();
        for (i, (nome, chiave)) in [("Lavoro", "focus_minutes"), ("Pausa", "short_break_minutes")].into_iter().enumerate() {
            let z = r(188.0, CIMA + 30.0 + 42.0 * i as f64, 176.0, 34.0);
            let cy = z.y + 17.0;
            self.pillola(z, 17.0, self.st.testo, 0.08)?;
            self.testo(nome, z.x + 14.0, cy, 12.0, NORMALE, (self.st.testo, 0.65), 60.0, 0.0);
            let n = isle.minuti(chiave).to_string();
            self.testo(&n, z.x + 108.0, cy, 15.0, FORTE, (self.st.testo, 1.0), 40.0, 1.0);
            for (dx, icona, d) in [(130.0, "meno", -1), (158.0, "piu", 1)] {
                self.tondo(icona, z.x + dx, cy, 12.0, 12.0, 0.0, libero.then_some(Gesto::Minuti(chiave, d)))?;
            }
        }

        let (etichetta, icona, metodo) = match (t.running, libero) {
            (true, _) => ("Pausa", "pausa", "Pause"),
            (_, true) => ("Avvia", "play", "Start"),
            _ => ("Riprendi", "play", "Start"),
        };
        let g = Gesto::Timer(metodo);
        let z = r(LARGA - PAD - 112.0, CIMA + 51.0, 112.0, 36.0);
        let cy = z.y + 18.0;
        self.pillola(z, 18.0, self.st.accento, if self.su(&g) { 0.85 } else { 1.0 })?;
        let c = (sopra_colore(self.st.accento), 1.0);
        self.icona(icona, z.x + 24.0, cy, 13.0, c)?;
        self.testo(etichetta, z.x + 38.0, cy, 13.0, FORTE, c, 70.0, 0.0);
        self.zona(z, g);
        if !libero {
            self.tondo("azzera", z.x - 24.0, cy, 17.0, 14.0, 0.1, Some(Gesto::Timer("Stop")))?;
        }
        let oggi = match t.today_sessions {
            0 => "Nessuna sessione oggi".to_owned(),
            1 => "1 sessione oggi".to_owned(),
            n => format!("{n} sessioni oggi"),
        };
        self.testo(&oggi, LARGA - PAD, CIMA + 108.0, 12.0, NORMALE, (self.st.testo, 0.55), 170.0, 1.0);
        Ok(())
    }

    fn promemoria(&mut self, p: &IsleAperta, isle: &Isle, scorri: f64) -> R {
        self.campo(r(PAD, CIMA, LARGA - 2.0 * PAD, 32.0), "piu", &p.testo, "Nuovo promemoria, poi Invio")?;
        let area = r(PAD, CIMA + 40.0, LARGA - 2.0 * PAD, PAGINA - 40.0);
        if isle.compiti.is_empty() {
            self.testo("Niente da fare", LARGA / 2.0, area.y + 46.0, 13.0, FORTE, (self.st.testo, 0.55), 300.0, 0.5);
            return Ok(());
        }
        self.lista(area, 28.0, isle.compiti.len(), scorri, |t, i, y| {
            let c = &isle.compiti[i];
            let cy = y + 14.0;
            let (fatto, togli) = (Gesto::Completa(c.id, !c.done), Gesto::TogliCompito(c.id));
            let su = t.su(&fatto) || t.su(&togli);
            if su {
                t.pillola(r(area.x, y + 1.0, area.w, 26.0), 9.0, t.st.testo, 0.06)?;
            }
            t.cr.new_path();
            t.cr.arc(area.x + 16.0, cy, 7.5, 0.0, 2.0 * PI);
            if c.done {
                colora(t.cr, t.st.accento, 1.0);
                t.cr.fill()?;
                t.icona("spunta", area.x + 16.0, cy, 10.0, (sopra_colore(t.st.accento), 1.0))?;
            } else {
                colora(t.cr, t.st.testo, if su { 0.7 } else { 0.4 });
                t.cr.set_line_width(1.5);
                t.cr.stroke()?;
            }
            let a = if c.done { 0.4 } else { 1.0 };
            let w = t.testo(&c.title, area.x + 34.0, cy, 13.5, NORMALE, (t.st.testo, a), area.w - 72.0, 0.0);
            if c.done {
                colora(t.cr, t.st.testo, 0.45);
                t.cr.rectangle(area.x + 34.0, cy, w, 1.5);
                t.cr.fill()?;
            }
            if su {
                t.tondo("chiudi", area.x + area.w - 16.0, cy, 10.0, 11.0, 0.0, Some(togli))?;
            }
            t.zona(r(area.x, y, area.w, 28.0), fatto);
            Ok(())
        })
    }

    fn calendario(&mut self, p: &IsleAperta, isle: &Isle, scorri: f64) -> R {
        // mese
        let (x0, y0, cella, riga) = (PAD, CIMA, 28.0, 18.0);
        let oggi = isle::oggi();
        let l = p.lingua;
        let titolo = maiuscola(&p.giorno.format_localized("%B %Y", l).to_string());
        self.testo(&titolo, x0 + 6.0, y0 + 9.0, 12.5, FORTE, (self.st.accento, 1.0), 130.0, 0.0);
        self.tondo("sinistra", x0 + 7.0 * cella - 32.0, y0 + 9.0, 10.0, 11.0, 0.0, Some(Gesto::Mese(-1)))?;
        self.tondo("destra", x0 + 7.0 * cella - 10.0, y0 + 9.0, 10.0, 11.0, 0.0, Some(Gesto::Mese(1)))?;
        for (i, g) in isle::mese(p.giorno, da_domenica(l)).enumerate() {
            let (c, f) = ((i % 7) as f64, (i / 7) as f64);
            let cx = x0 + cella * (c + 0.5);
            if i < 7 {
                let n: String = g.format_localized("%a", l).to_string().chars().take(1).collect();
                self.testo(&n.to_uppercase(), cx, y0 + 28.0, 10.0, FORTE, (self.st.testo, 0.55), cella, 0.5);
            }
            if g.month() != p.giorno.month() {
                continue;
            }
            let cy = y0 + 45.0 + riga * f;
            let gesto = Gesto::Giorno(g);
            let tondo = r(cx - 9.0, cy - 9.0, 18.0, 18.0);
            let mut colore = (self.st.testo, if g.weekday().number_from_monday() > 5 { 0.6 } else { 1.0 });
            if g == oggi {
                self.pillola(tondo, 9.0, self.st.accento, 1.0)?;
                colore = (sopra_colore(self.st.accento), 1.0);
            } else if g == p.giorno || self.su(&gesto) {
                self.pillola(tondo, 9.0, self.st.testo, if g == p.giorno { 0.25 } else { 0.12 })?;
            }
            self.testo(&g.day().to_string(), cx, cy, 11.0, FORTE, colore, cella, 0.5);
            if isle.del_giorno(g).next().is_some() {
                self.pillola(r(cx + 6.0, cy - 9.0, 5.0, 5.0), 2.5, self.st.urgente, 1.0)?;
            }
            self.zona(r(cx - cella / 2.0, cy - riga / 2.0, cella, riga), gesto);
        }

        // giornata
        let x = x0 + 7.0 * cella + 24.0;
        let w = LARGA - PAD - x;
        let nome = maiuscola(&p.giorno.format_localized("%A %-d %B", l).to_string());
        self.testo(&nome, x + 4.0, y0 + 9.0, 14.0, FORTE, (self.st.testo, 1.0), w, 0.0);
        self.campo(r(x, y0 + 24.0, w, 30.0), "piu", &p.testo, "Nuovo evento: Cena 20:00")?;
        let area = r(x, y0 + 62.0, w, PAGINA - 62.0);
        let eventi: Vec<_> = isle.del_giorno(p.giorno).collect();
        if eventi.is_empty() {
            self.testo("Nessun evento", x + w / 2.0, area.y + 34.0, 13.0, FORTE, (self.st.testo, 0.55), w, 0.5);
            return Ok(());
        }
        self.lista(area, 30.0, eventi.len(), scorri, |t, i, y| {
            let e = eventi[i];
            let z = r(area.x, y, area.w, 27.0);
            let cy = y + 13.5;
            let togli = Gesto::TogliEvento(e.id);
            t.pillola(z, 8.0, t.st.testo, 0.08)?;
            t.pillola(r(z.x + 11.0, cy - 3.5, 7.0, 7.0), 3.5, t.st.accento, 1.0)?;
            let quando = match (&e.start, &e.end) {
                (Some(a), Some(b)) => format!("{a}–{b}"),
                (Some(a), None) => a.clone(),
                _ => "tutto il giorno".into(),
            };
            let fine = z.x + z.w - 30.0;
            let wq = t.testo(&quando, fine, cy, 11.0, NORMALE, (t.st.testo, 0.7), 110.0, 1.0);
            t.testo(&e.title, z.x + 27.0, cy, 13.0, FORTE, (t.st.testo, 1.0), z.w - 66.0 - wq, 0.0);
            t.tondo("chiudi", z.x + z.w - 15.0, cy, 10.0, 11.0, 0.0, Some(togli))
        })
    }

    // ── Menù ────────────────────────────────────────────────────────────────

    fn menu(&mut self, m: &MenuAperto, w: f64, visibile: f64, scorri: f64) -> R {
        let mut righe = Vec::new();
        righe_menu(&m.voci, &m.espansi, 0, &mut righe);
        if righe.is_empty() {
            self.testo("Menù vuoto", w / 2.0, PAD_MENU + RIGA_MENU / 2.0, 13.0, NORMALE, (self.st.testo, 0.5), w, 0.5);
            return Ok(());
        }
        let alto: f64 = righe.iter().map(|(_, v)| if v.separatore { RIGA_SEP } else { RIGA_MENU }).sum();
        self.esito.scorri_max = (alto + 2.0 * PAD_MENU - visibile).max(0.0);
        let mut y = PAD_MENU - scorri.clamp(0.0, self.esito.scorri_max);
        let segni = righe.iter().any(|(_, v)| v.spunta.is_some());
        for (livello, v) in righe {
            if v.separatore {
                colora(self.cr, self.st.testo, 0.15);
                self.cr.rectangle(PAD_MENU + 10.0, y + 4.0, w - 2.0 * PAD_MENU - 20.0, 1.0);
                self.cr.fill()?;
                y += RIGA_SEP;
                continue;
            }
            let z = r(PAD_MENU, y, w - 2.0 * PAD_MENU, RIGA_MENU);
            let cy = y + RIGA_MENU / 2.0;
            let g = if v.sottomenu.is_some() { Gesto::Sottomenu(v.id) } else { Gesto::Voce(v.id) };
            if v.attiva && self.su(&g) {
                self.pillola(z, 10.0, self.st.testo, 0.12)?;
            }
            let c = (self.st.testo, if v.attiva { 1.0 } else { 0.4 });
            let mut x = z.x + 12.0 + 16.0 * f64::from(livello);
            if v.spunta == Some(true) {
                self.icona("spunta", x + 6.0, cy, 12.0, (self.st.accento, c.1))?;
            }
            if segni {
                x += 20.0;
            }
            self.testo(&v.testo, x, cy, 13.0, NORMALE, c, z.x + z.w - x - 26.0, 0.0);
            if v.sottomenu.is_some() {
                let freccia = if m.espansi.contains(&v.id) { "giu" } else { "destra" };
                self.icona(freccia, z.x + z.w - 16.0, cy, 11.0, (self.st.testo, 0.6))?;
            }
            if v.attiva {
                self.zona(z, g);
            }
            y += RIGA_MENU;
        }
        Ok(())
    }
}

fn maiuscola(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|p| p.to_uppercase().chain(c).collect()).unwrap_or_default()
}

/// Dove la settimana comincia di domenica, tra i paesi più comuni.
fn da_domenica(l: Locale) -> bool {
    let nome = format!("{l:?}");
    ["en_US", "en_CA", "pt_BR", "ja_JP", "ko_KR", "he_IL", "es_MX", "en_IN", "zh_TW"].contains(&nome.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::isle::{Compito, Evento};

    fn prova(c: &Contenuto, isle: &Isle, scorri: f64) -> Esito {
        let st = Stile::default();
        let d = Dati { isle, rapide: &Rapide::default(), volume: None, batteria: None };
        prova_con(c, &d, scorri)
    }

    fn prova_con(c: &Contenuto, d: &Dati, scorri: f64) -> Esito {
        let st = Stile::default();
        let (w, h) = c.misura(&st, d);
        let s = cairo::ImageSurface::create(cairo::Format::ARgb32, w as i32, h as i32).unwrap();
        let q = Quadro { forma: r(0.0, 0.0, w, h), misura: (w, h), alfa: 1.0, scorri, sopra: None };
        let e = disegna(&Context::new(&s).unwrap(), &q, c, d, &st).unwrap();
        for (z, g) in &e.zone {
            assert!(z.x >= 0.0 && z.y >= 0.0 && z.x + z.w <= w && z.y + z.h <= h, "{g:?} fuori: {z:?}");
        }
        e
    }

    #[test]
    fn pagine_dentro_il_pannello() {
        let giorno = NaiveDate::from_ymd_opt(2026, 8, 15).unwrap(); // sei settimane
        let mut isle = Isle { attivo: true, ..Isle::default() };
        isle.musica = isle::Musica {
            available: true, title: "x ".repeat(200), length_us: 10, can_seek: true, can_play_pause: true, ..Default::default()
        };
        isle.compiti = (0..9).map(|id| Compito { id, title: "y ".repeat(90), done: id == 0 }).collect();
        isle.eventi = vec![Evento { id: 5, title: "z".into(), date: "2026-08-15".into(), start: None, end: None }];
        let apri = |pagina| Contenuto::Isle(IsleAperta { pagina, testo: "ciao".into(), giorno, lingua: Locale::it_IT });
        let e = prova(&apri(Pagina::Musica), &isle, 0.0);
        assert!(e.zone.iter().any(|z| z.1 == Gesto::Cerca));
        let e = prova(&apri(Pagina::Timer), &isle, 0.0);
        assert!(e.zone.iter().any(|z| z.1 == Gesto::Timer("Start")));
        let e = prova(&apri(Pagina::Promemoria), &isle, 9999.0);
        assert_eq!(e.scorri_max, 28.0 * 9.0 - 110.0);
        assert!(e.zone.iter().any(|z| z.1 == Gesto::Completa(8, true)));
        let e = prova(&apri(Pagina::Calendario), &isle, 0.0);
        assert!(e.zone.iter().any(|z| z.1 == Gesto::Giorno(giorno)) && e.zone.iter().any(|z| z.1 == Gesto::TogliEvento(5)));
    }

    #[test]
    fn rapide_e_password() {
        use crate::polkit::{Pam, Richiesta, Utente};
        use crate::rapide::{Bluetooth, Uscita, Wifi, tests::rete};
        let rapide = Rapide {
            wifi: Some(Wifi { acceso: true, reti: (0..12).map(|i| rete(&format!("rete {i}"), 50, i == 0, false)).collect(), attende: false }),
            bluetooth: Some(Bluetooth::default()),
            profilo: Some(("balanced".into(), vec![])),
            luminosita: Some(0.0),
            silenzio: Some(true),
            notte: Some(false),
            microfono_muto: Some(true),
            uscite: vec![Uscita { id: 1, nome: "a".into(), attiva: true }, Uscita { id: 2, nome: "b ".repeat(90), attiva: false }],
        };
        let isle = Isle::default();
        let pieno = Dati { isle: &isle, rapide: &rapide, volume: Some(Volume { percento: 140, muto: false }), batteria: None };
        let vuoto = Dati { rapide: &Rapide::default(), volume: None, ..pieno };
        let gesti = |a: RapideAperte, d: &Dati, s: f64| {
            prova_con(&Contenuto::Rapide(a), d, s).zone.into_iter().map(|z| z.1).collect::<Vec<_>>()
        };
        for sezione in [Sezione::Casa, Sezione::Wifi, Sezione::Bluetooth, Sezione::Uscite, Sezione::Spegni] {
            for d in [&pieno, &vuoto] {
                gesti(RapideAperte { sezione, errore: "x".into(), ..Default::default() }, d, 0.0);
            }
        }
        let g = gesti(RapideAperte::default(), &pieno, 0.0);
        assert!(g.contains(&Gesto::Cursore(Cursore::Volume)) && g.contains(&Gesto::Tasto(Tasto::Microfono)));
        // senza hardware restano blocca e spegni
        assert_eq!(gesti(RapideAperte::default(), &vuoto, 0.0).len(), 2);
        let g = gesti(RapideAperte { sezione: Sezione::Wifi, ..Default::default() }, &pieno, 999.0);
        assert!(g.contains(&Gesto::Rete("rete 11".into())) && !g.contains(&Gesto::Rete("rete 0".into())));
        // la password troppo corta non si può mandare
        for (p, si) in [("corta", false), ("abbastanza", true)] {
            let mut s = Segreto::default();
            s.aggiungi(p);
            let a = RapideAperte { sezione: Sezione::Wifi, password: Some((rete("x", 1, false, false), s)), ..Default::default() };
            assert_eq!(gesti(a, &pieno, 0.0).contains(&Gesto::Conferma), si);
        }

        let (fine, _r) = async_channel::bounded(1);
        let r = Richiesta {
            cookie: "c".into(), messaggio: "molto lungo ".repeat(80), azione: "org.x".into(),
            utenti: vec![Utente("a".into()), Utente("b".into())], fine,
        };
        let mut a = Accesso::nuovo(r);
        let chiede = |a| prova_con(&Contenuto::Password(Box::new(a)), &vuoto, 0.0).zone.iter().any(|z| z.1 == Gesto::Conferma);
        a.pam(Pam::Chiede("Password:".into(), true));
        a.segreto.aggiungi(&"x".repeat(400));
        assert!(chiede(a));
    }

    #[test]
    fn menu_e_sottomenu() {
        let v = |id, sottomenu| VoceMenu { id, testo: format!("voce {id}"), attiva: id != 2, sottomenu, ..Default::default() };
        let mut m = MenuAperto {
            chiave: String::new(),
            voci: vec![v(1, None), v(2, None), v(3, Some(vec![v(4, None)]))],
            espansi: HashSet::new(),
        };
        let gesti = |m: MenuAperto| prova(&Contenuto::Menu(m), &Isle::default(), 0.0).zone.into_iter().map(|z| z.1).collect::<Vec<_>>();
        let voci = m.voci.clone();
        assert_eq!(gesti(m), [Gesto::Voce(1), Gesto::Sottomenu(3)]); // la 2 è spenta
        m = MenuAperto { chiave: String::new(), voci, espansi: HashSet::from([3]) };
        assert_eq!(gesti(m), [Gesto::Voce(1), Gesto::Sottomenu(3), Gesto::Voce(4)]);
    }
}
