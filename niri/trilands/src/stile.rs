//! Aspetto della barra: `~/.config/niri/trilands.conf`, righe `chiave=valore`
//! scritte da sessione.py a partire dalle impostazioni di Open Bar.

use std::path::PathBuf;

pub type Colore = (f64, f64, f64);

pub struct Stile {
    pub altezza: f64,
    pub margine: f64,
    pub bordo: f64,
    /// Raggi di ogni isola: alto-sinistra, alto-destra, basso-destra, basso-sinistra.
    pub raggi: [[f64; 4]; 3],
    pub accento: Colore,
    pub sfondo: Colore,
    pub sfondo_alfa: f64,
    pub testo: Colore,
    pub evidenza: Colore,
    pub evidenza_alfa: f64,
    pub urgente: Colore,
    pub font: String,
    pub blur: bool,
    /// Tema delle icone delle app.
    pub icone: String,
    pub isle: bool,
    /// Isle si apre col puntatore sopra, dopo tanti millisecondi; se no, col clic.
    pub isle_al_passaggio: bool,
    pub isle_ritardo: f64,
    /// Cerca i testi delle canzoni in rete.
    pub isle_testi: bool,
}

impl Default for Stile {
    fn default() -> Self {
        // colori del tema vince_mag-dark-gruvbox, misure di Open Bar
        Self {
            altezza: 35.0,
            margine: 6.5,
            bordo: 2.0,
            raggi: [[30.0; 4]; 3],
            accento: esa(0x83a598),
            sfondo: esa(0x1b1d1c),
            sfondo_alfa: 0.6,
            testo: esa(0xe3e2be),
            evidenza: esa(0x474e48),
            evidenza_alfa: 0.8,
            urgente: esa(0xfb4934),
            font: "Sans Bold 10".into(),
            blur: true,
            icone: "Tela-circle-nord".into(),
            isle: true,
            isle_al_passaggio: true,
            isle_ritardo: 120.0,
            isle_testi: true,
        }
    }
}

fn esa(v: u32) -> Colore {
    let c = |s: u32| f64::from((v >> s) & 0xff) / 255.0;
    (c(16), c(8), c(0))
}

fn colore(s: &str) -> Option<Colore> {
    let s = s.strip_prefix('#')?;
    (s.len() == 6).then(|| u32::from_str_radix(s, 16).ok().map(esa))?
}

/// Un numero sensato, o niente: un file sbagliato non deve rompere la barra.
fn numero(s: &str, max: f64) -> Option<f64> {
    s.parse::<f64>().ok().filter(|n| n.is_finite() && (0.0..=max).contains(n))
}

fn quattro(s: &str) -> Option<[f64; 4]> {
    let v: Vec<f64> = s.split(',').filter_map(|n| numero(n.trim(), 200.0)).collect();
    v.try_into().ok()
}

fn metti<T>(dove: &mut T, valore: Option<T>, riga: &str) {
    match valore {
        Some(v) => *dove = v,
        None => eprintln!("trilands: valore non valido: {riga}"),
    }
}

impl Stile {
    pub fn leggi() -> Self {
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
            .unwrap_or_default();
        let testo = std::fs::read_to_string(base.join("niri/trilands.conf")).unwrap_or_default();
        Self::da_testo(&testo)
    }

    pub fn da_testo(testo: &str) -> Self {
        let mut s = Self::default();
        for riga in testo.lines().map(str::trim) {
            if riga.is_empty() || riga.starts_with('#') {
                continue;
            }
            let Some((k, v)) = riga.split_once('=').map(|(k, v)| (k.trim(), v.trim())) else {
                eprintln!("trilands: riga ignorata: {riga}");
                continue;
            };
            match k {
                "altezza" => metti(&mut s.altezza, numero(v, 100.0).filter(|n| *n >= 16.0), riga),
                "margine" => metti(&mut s.margine, numero(v, 100.0), riga),
                "bordo" => metti(&mut s.bordo, numero(v, 10.0), riga),
                "raggio" => metti(&mut s.raggi, numero(v, 200.0).map(|r| [[r; 4]; 3]), riga),
                "raggi-sinistra" => metti(&mut s.raggi[0], quattro(v), riga),
                "raggi-centro" => metti(&mut s.raggi[1], quattro(v), riga),
                "raggi-destra" => metti(&mut s.raggi[2], quattro(v), riga),
                "accento" => metti(&mut s.accento, colore(v), riga),
                "sfondo" => metti(&mut s.sfondo, colore(v), riga),
                "sfondo-alfa" => metti(&mut s.sfondo_alfa, numero(v, 1.0), riga),
                "testo" => metti(&mut s.testo, colore(v), riga),
                "evidenza" => metti(&mut s.evidenza, colore(v), riga),
                "evidenza-alfa" => metti(&mut s.evidenza_alfa, numero(v, 1.0), riga),
                "font" => s.font = v.to_owned(),
                "blur" => s.blur = v != "no",
                "icone" => s.icone = v.to_owned(),
                "isle" => s.isle = v != "no",
                "isle-apri" => s.isle_al_passaggio = v != "clic",
                "isle-ritardo" => metti(&mut s.isle_ritardo, numero(v, 1000.0), riga),
                "isle-testi" => s.isle_testi = v != "no",
                _ => eprintln!("trilands: chiave sconosciuta: {k}"),
            }
        }
        // come Open Bar: mai oltre metà altezza
        for r in s.raggi.iter_mut().flatten() {
            *r = r.min(s.altezza / 2.0);
        }
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valori_e_limiti() {
        let s = Stile::da_testo(
            "# nota\naltezza=40\nraggio=30\nraggi-destra=0,4,8,99\naccento=#d65d0e\nblur=no\n",
        );
        assert_eq!(s.altezza, 40.0);
        assert_eq!(s.raggi[0], [20.0; 4]);
        assert_eq!(s.raggi[2], [0.0, 4.0, 8.0, 20.0]);
        assert_eq!(s.accento, esa(0xd65d0e));
        assert!(!s.blur);
    }

    #[test]
    fn valori_sbagliati_ignorati() {
        let s = Stile::da_testo("altezza=NaN\nbordo=-1\naccento=rosso\nraggi-centro=1,2\nboh\n");
        let d = Stile::default();
        assert_eq!((s.altezza, s.bordo, s.accento), (d.altezza, d.bordo, d.accento));
        assert_eq!(s.raggi[1], [17.5; 4]);
    }
}
