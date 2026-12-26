//! Disegno delle tre isole con Cairo e Pango. Coordinate logiche.

use std::f64::consts::PI;

use cairo::Context;

use crate::sistema::{Batteria, Rete, Volume};
use crate::stile::{Colore, Stile};

#[derive(Clone, PartialEq, Debug)]
pub struct Punto {
    pub id: u64,
    pub attivo: bool,
    pub urgente: bool,
    pub occupato: bool,
}

/// Tutto ciò che si vede in una barra: se non cambia, non si ridisegna.
#[derive(Clone, PartialEq, Debug)]
pub struct Vista {
    pub punti: Vec<Punto>,
    pub titolo: String,
    pub orologio: String,
    pub rete: Rete,
    pub volume: Option<Volume>,
    pub batteria: Option<Batteria>,
    pub sopra: Option<Azione>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Azione {
    Workspace(u64),
    Volume,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Rett {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rett {
    pub fn contiene(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
}

#[derive(Default)]
pub struct Esito {
    pub isole: Vec<(Rett, [f64; 4])>,
    pub zone: Vec<(Rett, Azione)>,
}

/// Contenuto di un'isola, già misurato.
enum Voce {
    Punto(Punto),
    Testo(pango::Layout, f64),
    Icona(Icona),
}

enum Icona {
    Rete(Rete),
    Volume(Volume),
    Batteria(Batteria),
}

const PAD: f64 = 10.0;
const ICONA: f64 = 16.0;
const PUNTO: f64 = 8.0;
const PUNTO_ATTIVO: f64 = 22.0;

struct Bottone {
    voci: Vec<Voce>,
    azione: Option<Azione>,
    pad: f64,
}

impl Bottone {
    fn larghezza(&self) -> f64 {
        let voci: f64 = self.voci.iter().map(larghezza_voce).sum();
        voci + 6.0 * (self.voci.len().saturating_sub(1)) as f64 + 2.0 * self.pad
    }
}

fn larghezza_voce(v: &Voce) -> f64 {
    match v {
        Voce::Punto(p) if p.attivo => PUNTO_ATTIVO,
        Voce::Punto(_) => PUNTO,
        Voce::Testo(_, w) => *w,
        Voce::Icona(_) => ICONA,
    }
}

fn testo(cr: &Context, stile: &Stile, s: &str, max: Option<f64>) -> Voce {
    let l = pangocairo::functions::create_layout(cr);
    l.set_font_description(Some(&pango::FontDescription::from_string(&stile.font)));
    let attr = pango::AttrList::new();
    attr.insert(pango::AttrFontFeatures::new("tnum")); // cifre di larghezza fissa
    l.set_attributes(Some(&attr));
    l.set_single_paragraph_mode(true);
    l.set_text(s);
    if let Some(m) = max
        && f64::from(l.pixel_size().0) > m
    {
        l.set_ellipsize(pango::EllipsizeMode::End);
        l.set_width((m.max(1.0) * f64::from(pango::SCALE)) as i32);
    }
    let w = f64::from(l.pixel_size().0);
    Voce::Testo(l, w)
}

fn sagoma(cr: &Context, r: Rett, [tl, tr, br, bl]: [f64; 4]) {
    let Rett { x, y, w, h } = r;
    cr.new_sub_path();
    cr.arc(x + w - tr, y + tr, tr, -PI / 2.0, 0.0);
    cr.arc(x + w - br, y + h - br, br, 0.0, PI / 2.0);
    cr.arc(x + bl, y + h - bl, bl, PI / 2.0, PI);
    cr.arc(x + tl, y + tl, tl, PI, 1.5 * PI);
    cr.close_path();
}

fn colora(cr: &Context, (r, g, b): Colore, a: f64) {
    cr.set_source_rgba(r, g, b, a);
}

pub fn disegna(cr: &Context, larghezza: f64, v: &Vista, st: &Stile) -> Result<Esito, cairo::Error> {
    // sinistra
    let mut sinistra: Vec<Bottone> = v
        .punti
        .iter()
        .map(|p| Bottone {
            voci: vec![Voce::Punto(p.clone())],
            azione: Some(Azione::Workspace(p.id)),
            pad: 5.0,
        })
        .collect();
    if !v.titolo.is_empty() {
        let max = (larghezza * 0.25).min(420.0);
        sinistra.push(Bottone { voci: vec![testo(cr, st, &v.titolo, Some(max))], azione: None, pad: PAD });
    }
    // centro
    let centro =
        vec![Bottone { voci: vec![testo(cr, st, &v.orologio, None)], azione: None, pad: PAD + 4.0 }];
    // destra
    let mut destra =
        vec![Bottone { voci: vec![Voce::Icona(Icona::Rete(v.rete))], azione: None, pad: PAD }];
    if let Some(vol) = v.volume {
        destra.push(Bottone {
            voci: vec![Voce::Icona(Icona::Volume(vol)), testo(cr, st, &format!("{}%", vol.percento), None)],
            azione: Some(Azione::Volume),
            pad: PAD,
        });
    }
    if let Some(b) = v.batteria {
        destra.push(Bottone {
            voci: vec![Voce::Icona(Icona::Batteria(b)), testo(cr, st, &format!("{}%", b.percento), None)],
            azione: None,
            pad: PAD,
        });
    }

    let mut esito = Esito::default();
    for (i, isola) in [sinistra, centro, destra].into_iter().enumerate() {
        if isola.is_empty() {
            continue;
        }
        // margine interno alle estremità, perché il contenuto stia nella curva
        let estremo = st.bordo + 4.0;
        let w = (isola.iter().map(Bottone::larghezza).sum::<f64>() + 2.0 * estremo).ceil();
        let x = match i {
            0 => 0.0,
            1 => ((larghezza - w) / 2.0).round(),
            _ => larghezza - w,
        };
        let r = Rett { x, y: 0.0, w, h: st.altezza };
        disegna_isola(cr, r, st.raggi[i], &isola, estremo, v.sopra, st, &mut esito.zone)?;
        esito.isole.push((r, st.raggi[i]));
    }
    Ok(esito)
}

#[allow(clippy::too_many_arguments)]
fn disegna_isola(
    cr: &Context,
    r: Rett,
    raggi: [f64; 4],
    bottoni: &[Bottone],
    estremo: f64,
    sopra: Option<Azione>,
    st: &Stile,
    zone: &mut Vec<(Rett, Azione)>,
) -> Result<(), cairo::Error> {
    sagoma(cr, r, raggi);
    colora(cr, st.sfondo, st.sfondo_alfa);
    cr.fill()?;

    let n = bottoni.len();
    let mut x = r.x + estremo;
    for (i, b) in bottoni.iter().enumerate() {
        let w = b.larghezza();
        if let Some(a) = b.azione {
            // il primo e l'ultimo arrivano al bordo dell'isola
            let da = if i == 0 { r.x } else { x };
            let fino = if i + 1 == n { r.x + r.w } else { x + w };
            let zona = Rett { x: da, y: 0.0, w: fino - da, h: r.h };
            if sopra == Some(a) {
                cr.save()?;
                sagoma(cr, r, raggi);
                cr.clip();
                cr.rectangle(zona.x, zona.y, zona.w, zona.h);
                colora(cr, st.evidenza, st.evidenza_alfa);
                cr.fill()?;
                cr.restore()?;
            }
            zone.push((zona, a));
        }
        let mut vx = x + b.pad;
        for voce in &b.voci {
            disegna_voce(cr, voce, vx, r.h / 2.0, st)?;
            vx += larghezza_voce(voce) + 6.0;
        }
        x += w;
    }

    if st.bordo > 0.0 {
        let m = st.bordo / 2.0;
        let interno = Rett { x: r.x + m, y: r.y + m, w: r.w - st.bordo, h: r.h - st.bordo };
        sagoma(cr, interno, raggi.map(|q| (q - m).max(0.0)));
        colora(cr, st.accento, 1.0);
        cr.set_line_width(st.bordo);
        cr.stroke()?;
    }
    Ok(())
}

fn disegna_voce(cr: &Context, v: &Voce, x: f64, cy: f64, st: &Stile) -> Result<(), cairo::Error> {
    match v {
        Voce::Testo(l, _) => {
            cr.move_to(x, cy - f64::from(l.pixel_size().1) / 2.0);
            colora(cr, st.testo, 1.0);
            pangocairo::functions::show_layout(cr, l);
        }
        Voce::Punto(p) => {
            let w = larghezza_voce(v);
            let r = Rett { x, y: cy - PUNTO / 2.0, w, h: PUNTO };
            sagoma(cr, r, [PUNTO / 2.0; 4]);
            match (p.urgente, p.attivo, p.occupato) {
                (true, _, _) => colora(cr, st.urgente, 1.0),
                (_, true, _) => colora(cr, st.accento, 1.0),
                (_, _, true) => colora(cr, st.testo, 0.7),
                _ => colora(cr, st.testo, 0.25),
            }
            cr.fill()?;
        }
        Voce::Icona(i) => icona(cr, i, x, cy, st)?,
    }
    Ok(())
}

fn icona(cr: &Context, i: &Icona, x: f64, cy: f64, st: &Stile) -> Result<(), cairo::Error> {
    cr.set_line_width(1.6);
    cr.set_line_cap(cairo::LineCap::Round);
    match i {
        Icona::Rete(Rete::Cavo) => {
            colora(cr, st.testo, 1.0);
            // presa di rete
            cr.rectangle(x + 2.0, cy - 5.0, 12.0, 10.0);
            for k in 0..3 {
                let px = x + 5.0 + 3.0 * f64::from(k);
                cr.move_to(px, cy + 1.0);
                cr.line_to(px, cy + 4.0);
            }
            cr.stroke()?;
        }
        Icona::Rete(r) => {
            let livello = if let Rete::Wifi(n) = r { *n } else { 0 };
            let (cx, base) = (x + 8.0, cy + 5.0);
            for k in 1..=3u8 {
                colora(cr, st.testo, if k <= livello { 1.0 } else { 0.3 });
                if k == 1 {
                    cr.arc(cx, base - 0.5, 1.5, 0.0, 2.0 * PI);
                    cr.fill()?;
                } else {
                    cr.new_path();
                    cr.arc(cx, base, 4.5 * f64::from(k - 1), -0.75 * PI, -0.25 * PI);
                    cr.stroke()?;
                }
            }
            if livello == 0 {
                colora(cr, st.urgente, 1.0);
                cr.move_to(x + 2.0, cy + 6.0);
                cr.line_to(x + 14.0, cy - 6.0);
                cr.stroke()?;
            }
        }
        Icona::Volume(v) => {
            colora(cr, st.testo, 1.0);
            cr.move_to(x + 1.0, cy - 2.5);
            cr.line_to(x + 3.5, cy - 2.5);
            cr.line_to(x + 7.5, cy - 6.0);
            cr.line_to(x + 7.5, cy + 6.0);
            cr.line_to(x + 3.5, cy + 2.5);
            cr.line_to(x + 1.0, cy + 2.5);
            cr.close_path();
            cr.fill()?;
            if v.muto {
                colora(cr, st.urgente, 1.0);
                cr.move_to(x + 10.0, cy - 2.5);
                cr.line_to(x + 15.0, cy + 2.5);
                cr.move_to(x + 15.0, cy - 2.5);
                cr.line_to(x + 10.0, cy + 2.5);
                cr.stroke()?;
            } else {
                for (k, soglia) in [(1.0, 0), (2.0, 50)] {
                    colora(cr, st.testo, if v.percento > soglia { 1.0 } else { 0.3 });
                    cr.new_path();
                    cr.arc(x + 8.0, cy, 3.0 * k + 0.5, -0.27 * PI, 0.27 * PI);
                    cr.stroke()?;
                }
            }
        }
        Icona::Batteria(b) => {
            let scarica = b.percento <= 15 && !b.in_carica;
            let c = if scarica { st.urgente } else { st.testo };
            colora(cr, c, 1.0);
            cr.set_line_width(1.3);
            cr.rectangle(x + 0.7, cy - 4.3, 12.6, 8.6);
            cr.stroke()?;
            cr.rectangle(x + 14.2, cy - 2.0, 1.6, 4.0);
            cr.fill()?;
            colora(cr, if b.in_carica { st.accento } else { c }, 1.0);
            cr.rectangle(x + 2.3, cy - 2.7, 9.4 * f64::from(b.percento) / 100.0, 5.4);
            cr.fill()?;
        }
    }
    Ok(())
}

/// Rettangoli interi (x, y, larghezza, altezza) che coprono un'isola senza uscire
/// dagli angoli: la regione del blur, che Wayland accetta solo così.
pub fn regione(r: Rett, [tl, tr, br, bl]: [f64; 4]) -> Vec<(i32, i32, i32, i32)> {
    // rientro dell'arco alla riga y, a distanza d dal lato orizzontale
    let rientro = |raggio: f64, d: f64| {
        if d >= raggio { 0.0 } else { raggio - (raggio * raggio - (raggio - d).powi(2)).max(0.0).sqrt() }
    };
    let mut righe: Vec<(i32, i32, i32, i32)> = Vec::new();
    for y in 0..r.h.floor() as i32 {
        let (alto, basso) = (f64::from(y) + 0.5, r.h - f64::from(y) - 0.5);
        let sx = rientro(tl, alto).max(rientro(bl, basso));
        let dx = rientro(tr, alto).max(rientro(br, basso));
        let da = (r.x + sx).ceil() as i32;
        let a = (r.x + r.w - dx).floor() as i32;
        if a <= da {
            continue;
        }
        let ry = r.y as i32 + y;
        match righe.last_mut() {
            // righe uguali: un rettangolo solo
            Some(u) if u.0 == da && u.2 == a - da && u.1 + u.3 == ry => u.3 += 1,
            _ => righe.push((da, ry, a - da, 1)),
        }
    }
    righe
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regione_dentro_la_sagoma() {
        let r = Rett { x: 10.0, y: 0.0, w: 100.0, h: 35.0 };
        assert_eq!(regione(r, [0.0; 4]), vec![(10, 0, 100, 35)]);
        let tondi = regione(r, [17.5; 4]);
        assert!(tondi[0].0 > 20 && tondi[0].2 < 80);
        assert_eq!(tondi.iter().map(|t| t.3).sum::<i32>(), 35);
        assert!(tondi.iter().all(|t| t.0 >= 10 && t.0 + t.2 <= 110));
    }

    #[test]
    fn isole_e_zone() {
        let s = cairo::ImageSurface::create(cairo::Format::ARgb32, 1280, 35).unwrap();
        let cr = Context::new(&s).unwrap();
        let v = Vista {
            punti: vec![Punto { id: 7, attivo: true, urgente: false, occupato: true }],
            titolo: "titolo molto lungo ".repeat(40),
            orologio: "sab 26 dic  10:16".into(),
            rete: Rete::Wifi(2),
            volume: Some(Volume { percento: 45, muto: false }),
            batteria: Some(Batteria { percento: 80, in_carica: true }),
            sopra: Some(Azione::Volume),
        };
        let e = disegna(&cr, 1280.0, &v, &Stile::default()).unwrap();
        assert_eq!(e.isole.len(), 3);
        // non si sovrappongono e stanno nello schermo
        assert!(e.isole[0].0.x + e.isole[0].0.w < e.isole[1].0.x);
        assert!(e.isole[1].0.x + e.isole[1].0.w < e.isole[2].0.x);
        assert_eq!(e.isole[2].0.x + e.isole[2].0.w, 1280.0);
        assert_eq!(e.zone[0].1, Azione::Workspace(7));
        assert_eq!(e.zone[0].0.x, 0.0); // fino al bordo dello schermo
        assert!(e.zone.iter().any(|z| z.1 == Azione::Volume));
    }
}
