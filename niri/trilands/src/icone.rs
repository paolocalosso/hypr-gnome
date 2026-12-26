//! Immagini: SVG e bitmap in pixel pronti per Cairo, e ricerca nel tema di icone.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use resvg::{tiny_skia, usvg};

use crate::stile::Colore;

/// ARGB32 di Cairo (BGRA premoltiplicato). Due immagini sono uguali solo se
/// sono la stessa: il confronto dei pixel a ogni ridisegno costerebbe troppo.
#[derive(Debug)]
pub struct Pixel {
    id: u64,
    pub w: i32,
    pub h: i32,
    dati: Vec<u8>,
}

impl PartialEq for Pixel {
    fn eq(&self, altra: &Self) -> bool {
        self.id == altra.id
    }
}

const LATO_MASSIMO: u32 = 4096;

impl Pixel {
    /// Da RGBA; `premoltiplicato` se i colori hanno già dentro l'alfa.
    fn da_rgba(w: u32, h: u32, mut dati: Vec<u8>, premoltiplicato: bool) -> Self {
        static ID: AtomicU64 = AtomicU64::new(0);
        for p in dati.as_chunks_mut::<4>().0 {
            if !premoltiplicato {
                let a = u16::from(p[3]);
                for c in &mut p[..3] {
                    *c = ((u16::from(*c) * a + 127) / 255) as u8;
                }
            }
            p.swap(0, 2);
        }
        Self { id: ID.fetch_add(1, Ordering::Relaxed), w: w as i32, h: h as i32, dati }
    }

    pub fn superficie(&self) -> Result<cairo::ImageSurface, cairo::Error> {
        cairo::ImageSurface::create_for_data(
            self.dati.clone(),
            cairo::Format::ARgb32,
            self.w,
            self.h,
            self.w * 4,
        )
    }

    /// Le icone "-symbolic" sono sagome: prendono il colore del testo.
    fn tingi(&mut self, (r, g, b): Colore) {
        for p in self.dati.as_chunks_mut::<4>().0 {
            let a = f64::from(p[3]);
            (p[0], p[1], p[2]) = ((b * a) as u8, (g * a) as u8, (r * a) as u8);
        }
    }
}

pub fn da_svg(dati: &[u8], lato: u32) -> Option<Pixel> {
    let albero = usvg::Tree::from_data(dati, &usvg::Options::default(), &usvg::Resolvers::default()).ok()?;
    let (w, h) = (albero.size().width(), albero.size().height());
    let k = lato as f32 / w.max(h);
    let mut tela = tiny_skia::Pixmap::new(lato, lato)?;
    let centra = |v: f32| (lato as f32 - v * k) / 2.0;
    let t = tiny_skia::Transform::from_scale(k, k).post_translate(centra(w), centra(h));
    resvg::render(&albero, t, &mut tela.as_mut());
    Some(Pixel::da_rgba(lato, lato, tela.take(), true))
}

/// Un file SVG disegnato a `lato`, o una bitmap ridotta se è molto più grande.
pub fn da_file(p: &Path, lato: u32) -> Option<Pixel> {
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("svg")) {
        return da_svg(&std::fs::read(p).ok()?, lato);
    }
    let mut lettore = image::ImageReader::open(p).ok()?.with_guessed_format().ok()?;
    let mut limiti = image::Limits::default();
    limiti.max_image_width = Some(LATO_MASSIMO);
    limiti.max_image_height = Some(LATO_MASSIMO);
    lettore.limits(limiti);
    let mut img = lettore.decode().ok()?;
    if img.width().min(img.height()) > lato {
        img = img.resize_to_fill(lato, lato, image::imageops::FilterType::Triangle);
    }
    let rgba = img.into_rgba8();
    Some(Pixel::da_rgba(rgba.width(), rgba.height(), rgba.into_raw(), false))
}

/// Le icone mandate dall'app via D-Bus: ARGB in ordine di rete, più misure.
pub fn da_pixmap(misure: Vec<(i32, i32, Vec<u8>)>, lato: u32) -> Option<Pixel> {
    let valide = misure.into_iter().filter(|(w, h, d)| {
        (1..=1024).contains(w) && (1..=1024).contains(h) && d.len() == (*w * *h * 4) as usize
    });
    // la più piccola che basta, altrimenti la più grande
    let (w, h, mut d) = valide.min_by_key(|(w, _, _)| {
        let w = *w as u32;
        if w >= lato { (0, w) } else { (1, u32::MAX - w) }
    })?;
    for p in d.as_chunks_mut::<4>().0 {
        p.rotate_left(1); // ARGB → RGBA
    }
    Some(Pixel::da_rgba(w as u32, h as u32, d, false))
}

struct Cartella {
    percorso: String,
    min: u32,
    max: u32,
}

impl Cartella {
    fn distanza(&self, lato: u32) -> u32 {
        self.min.saturating_sub(lato) + lato.saturating_sub(self.max)
    }
}

/// Un tema di icone con quelli da cui eredita, fino a hicolor.
pub struct Tema {
    basi: Vec<PathBuf>,
    catena: Vec<(String, Vec<Cartella>)>,
}

fn basi() -> Vec<PathBuf> {
    let casa = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let dati = std::env::var_os("XDG_DATA_HOME").map_or(casa.join(".local/share"), PathBuf::from);
    let sistema = std::env::var("XDG_DATA_DIRS").ok().filter(|s| !s.is_empty());
    let sistema = sistema.unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    let mut v = vec![dati.join("icons"), casa.join(".icons")];
    v.extend(sistema.split(':').map(|d| Path::new(d).join("icons")));
    v
}

/// (cartelle, temi ereditati) da un index.theme.
fn indice(testo: &str) -> (Vec<Cartella>, Vec<String>) {
    let mut cartelle = Vec::new();
    let mut eredita = Vec::new();
    for sezione in testo.split("\n[") {
        let Some((nome, corpo)) = sezione.trim_start_matches('[').split_once(']') else { continue };
        let chiave = |k: &str| {
            corpo.lines().find_map(|r| {
                let (a, b) = r.split_once('=')?;
                (a.trim() == k).then(|| b.trim())
            })
        };
        if nome == "Icon Theme" {
            eredita = chiave("Inherits")
                .map(|v| v.split(',').map(|s| s.trim().to_owned()).collect())
                .unwrap_or_default();
            continue;
        }
        let n = |k| chiave(k).and_then(|v| v.parse::<u32>().ok());
        let Some(size) = n("Size") else { continue };
        let scala = n("Scale").unwrap_or(1).clamp(1, 8);
        let (min, max) = match chiave("Type") {
            Some("Fixed") => (size, size),
            Some("Scalable") => (n("MinSize").unwrap_or(size), n("MaxSize").unwrap_or(size)),
            _ => {
                let t = n("Threshold").unwrap_or(2);
                (size.saturating_sub(t), size.saturating_add(t))
            }
        };
        cartelle.push(Cartella {
            percorso: nome.to_owned(),
            min: min.saturating_mul(scala),
            max: max.saturating_mul(scala),
        });
    }
    (cartelle, eredita)
}

impl Tema {
    pub fn leggi(nome: &str) -> Self {
        Self::da(basi(), nome)
    }

    fn da(basi: Vec<PathBuf>, nome: &str) -> Self {
        let mut catena: Vec<(String, Vec<Cartella>)> = Vec::new();
        let mut attesa = vec!["hicolor".to_owned(), "Adwaita".to_owned(), nome.to_owned()];
        while let Some(n) = attesa.pop() {
            if n.contains('/') || n.starts_with('.') || catena.iter().any(|(c, _)| *c == n) {
                continue;
            }
            let testo = basi.iter().find_map(|b| std::fs::read_to_string(b.join(&n).join("index.theme")).ok());
            let Some(testo) = testo else { continue };
            let (cartelle, eredita) = indice(&testo);
            // hicolor per ultimo, come vuole la specifica
            attesa.extend(eredita.into_iter().rev().filter(|e| e != "hicolor"));
            catena.push((n, cartelle));
        }
        Self { basi, catena }
    }

    /// `extra`: la cartella che l'app dichiara per le sue icone.
    pub fn cerca(&self, nome: &str, extra: &str, lato: u32) -> Option<PathBuf> {
        if nome.starts_with('/') {
            return Some(PathBuf::from(nome)).filter(|p| p.is_file());
        }
        if nome.is_empty() || nome.contains('/') {
            return None;
        }
        if extra.starts_with('/')
            && let Some(p) = in_cartella(Path::new(extra), nome, 4, &mut 2000)
        {
            return Some(p);
        }
        for (tema, cartelle) in &self.catena {
            let mut ordinate: Vec<_> = cartelle.iter().collect();
            ordinate.sort_by_key(|c| c.distanza(lato));
            for c in ordinate {
                for b in &self.basi {
                    let dove = b.join(tema).join(&c.percorso);
                    if let Some(p) = con_estensione(&dove, nome) {
                        return Some(p);
                    }
                }
            }
        }
        con_estensione(Path::new("/usr/share/pixmaps"), nome)
    }

    pub fn icona(&self, nome: &str, extra: &str, lato: u32, tinta: Colore) -> Option<Pixel> {
        let p = self.cerca(nome, extra, lato)?;
        let mut px = da_file(&p, lato)?;
        if p.file_stem().is_some_and(|s| s.to_string_lossy().ends_with("-symbolic")) {
            px.tingi(tinta);
        }
        Some(px)
    }
}

fn con_estensione(dove: &Path, nome: &str) -> Option<PathBuf> {
    ["svg", "png"].iter().map(|e| dove.join(format!("{nome}.{e}"))).find(|p| p.is_file())
}

fn in_cartella(dove: &Path, nome: &str, livelli: u32, voci: &mut u32) -> Option<PathBuf> {
    if let Some(p) = con_estensione(dove, nome) {
        return Some(p);
    }
    if livelli == 0 {
        return None;
    }
    for v in std::fs::read_dir(dove).ok()?.flatten() {
        *voci = voci.checked_sub(1)?;
        if v.file_type().is_ok_and(|t| t.is_dir())
            && let Some(p) = in_cartella(&v.path(), nome, livelli - 1, voci)
        {
            return Some(p);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const SVG: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#ff0000"/></svg>"##;

    #[test]
    fn svg_e_pixmap() {
        let p = da_svg(SVG, 32).unwrap();
        assert_eq!((p.w, p.h, &p.dati[..4]), (32, 32, &[0, 0, 255, 255][..]));
        // ARGB di rete: mezzo rosso; quella con i dati sbagliati si scarta
        let m = vec![(1, 1, vec![128, 255, 0, 0]), (2, 2, vec![0; 3]), (-1, 5, vec![])];
        assert_eq!(da_pixmap(m, 36).unwrap().dati, [0, 0, 128, 128]);
        assert!(da_pixmap(vec![(40000, 40000, vec![])], 36).is_none());
    }

    #[test]
    fn tema_ed_eredita() {
        let base = std::env::temp_dir().join(format!("trilands-icone-{}", std::process::id()));
        let scrivi = |p: &str, d: &[u8]| {
            let p = base.join(p);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, d).unwrap();
        };
        scrivi("A/index.theme", b"[Icon Theme]\nInherits=B,hicolor\n[16]\nSize=16\nType=Fixed\n[32]\nSize=32\nType=Fixed\n");
        scrivi("B/index.theme", b"[Icon Theme]\nName=B\nInherits=A\n[s/apps]\nSize=48\nType=Scalable\nMinSize=8\nMaxSize=512\n");
        for f in ["A/16/uno.svg", "A/32/uno.svg", "B/s/apps/due.svg", "app/x/y/tre.svg"] {
            scrivi(f, SVG);
        }
        let t = Tema::da(vec![base.clone()], "A");
        assert!(t.cerca("uno", "", 36).unwrap().ends_with("A/32/uno.svg"));
        assert!(t.cerca("due", "", 36).unwrap().ends_with("B/s/apps/due.svg"));
        assert!(t.cerca("tre", base.join("app").to_str().unwrap(), 36).is_some());
        assert!(t.cerca("../A/16/uno", "", 36).is_none());
        std::fs::remove_dir_all(&base).unwrap();
    }
}
