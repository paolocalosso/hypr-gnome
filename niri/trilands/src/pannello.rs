//! Il pannello aperto sotto la barra: superficie, molle e chiusura.

use std::time::Instant;

use smithay_client_toolkit::reexports::client::protocol::wl_output;
use smithay_client_toolkit::reexports::protocols::wp::viewporter::client::wp_viewport::WpViewport;
use smithay_client_toolkit::shell::wlr_layer::LayerSurface;

use crate::Sfocatura;
use crate::disegno::Rett;
use crate::pagine::{Contenuto, Gesto};

/// Una molla smorzata: a differenza di una curva a tempo, si può cambiare meta a
/// metà strada senza scatti. Le costanti sono quelle di Isle.
pub struct Molla {
    pub ora: f64,
    pub meta: f64,
    velocita: f64,
    smorza: f64,
}

const RIGIDA: f64 = 155.0;

impl Molla {
    /// `rimbalzo`: supera di poco la meta (3,5%) prima di fermarsi.
    pub fn nuova(ora: f64, rimbalzo: bool) -> Self {
        Self { ora, meta: ora, velocita: 0.0, smorza: if rimbalzo { 18.0 } else { 25.0 } }
    }

    pub fn ferma(&self) -> bool {
        (self.ora - self.meta).abs() < 0.25 && self.velocita.abs() < 2.0
    }

    pub fn avanza(&mut self, dt: f64) {
        let mut resta = dt.clamp(0.0, 0.25);
        while resta > 0.0 && !self.ferma() {
            let h = resta.min(1.0 / 240.0);
            self.velocita += (-RIGIDA * (self.ora - self.meta) - self.smorza * self.velocita) * h;
            self.ora += self.velocita * h;
            resta -= h;
        }
        if self.ferma() {
            (self.ora, self.velocita) = (self.meta, 0.0);
        }
    }
}

/// Copre lo schermo sotto il pannello: un clic fuori lo chiude.
pub struct Telo {
    pub layer: LayerSurface,
    pub vista: WpViewport,
}

impl Drop for Telo {
    fn drop(&mut self) {
        self.vista.destroy();
    }
}

pub struct Pannello {
    pub contenuto: Contenuto,
    pub uscita: wl_output::WlOutput,
    pub layer: LayerSurface,
    pub sfocatura: Option<Sfocatura>,
    /// Misura della superficie, e della sagoma da aperta.
    pub superficie: (f64, f64),
    pub misura: (f64, f64),
    pub massima: f64,
    pub larga: Molla,
    pub alta: Molla,
    pub scala: i32,
    pub configurato: bool,
    pub chiude: bool,
    /// Aperto con un clic o da tastiera: resta finché non si clicca fuori.
    pub fisso: bool,
    pub teli: Vec<Telo>,
    pub zone: Vec<(Rett, Gesto)>,
    pub puntatore: Option<(f64, f64)>,
    /// Il cursore che si sta trascinando.
    pub trascina: Option<Gesto>,
    pub scorri: f64,
    pub scorri_max: f64,
    /// Un fotogramma è già chiesto al compositor.
    pub in_volo: bool,
    pub sporco: bool,
    pub ultimo: Instant,
}

impl Pannello {
    pub fn sagoma(&self) -> Rett {
        let (w, h) = (self.larga.ora.max(1.0), self.alta.ora.max(1.0));
        Rett { x: (self.superficie.0 - w) / 2.0, y: 0.0, w, h: h.min(self.superficie.1) }
    }

    pub fn anima(&self) -> bool {
        !(self.larga.ferma() && self.alta.ferma())
    }

    /// Il contenuto appare quando c'è abbastanza spazio per leggerlo.
    pub fn alfa(&self) -> f64 {
        ((self.alta.ora / self.misura.1.max(1.0) - 0.25) / 0.6).clamp(0.0, 1.0)
    }

    pub fn gesto(&self) -> Option<Gesto> {
        let p = self.puntatore?;
        self.zone.iter().find(|(z, _)| z.contiene(p)).map(|(_, g)| g.clone())
    }
}

impl Drop for Pannello {
    fn drop(&mut self) {
        if let Some(s) = self.sfocatura.take() {
            s.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn molla_arriva_e_si_ferma() {
        for rimbalzo in [true, false] {
            let mut m = Molla::nuova(0.0, rimbalzo);
            m.meta = 220.0;
            let mut cima: f64 = 0.0;
            for _ in 0..60 {
                m.avanza(1.0 / 60.0);
                cima = cima.max(m.ora);
            }
            assert!(m.ferma() && m.ora == 220.0);
            assert_eq!(cima > 221.0, rimbalzo, "{cima}");
            assert!(cima < 230.0);
        }
    }
}
