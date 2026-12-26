//! Lo stato di Isle: quello che `isled` pubblica in JSON, più il poco che
//! serve a mostrarlo (posizione del brano, riga del testo, ore del timer).

use std::sync::Arc;

use chrono::{DateTime, Local, NaiveDate};
use serde::Deserialize;

use crate::icone::Pixel;

pub const SERVIZIO: &str = "io.github.zickrian.isle.Daemon";
pub const PERCORSO: &str = "/io/github/zickrian/isle/Daemon";
pub const MUSICA: &str = "io.github.zickrian.isle.Media1";
pub const TIMER: &str = "io.github.zickrian.isle.Pomodoro1";
pub const COMPITI: &str = "io.github.zickrian.isle.Todo1";
pub const CALENDARIO: &str = "io.github.zickrian.isle.Calendar1";
pub const AVVISI: &str = "io.github.zickrian.isle.Reminders1";
pub const INTERFACCE: [&str; 5] = [MUSICA, TIMER, COMPITI, CALENDARIO, AVVISI];
pub const LATO_COPERTINA: u32 = 208;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Musica {
    pub available: bool,
    pub identity: String,
    pub status: String,
    pub title: String,
    pub artist: String,
    pub art_path: String,
    pub length_us: i64,
    pub position_us: i64,
    pub sampled_at_ms: i64,
    pub rate: f64,
    pub can_go_next: bool,
    pub can_go_previous: bool,
    pub can_play_pause: bool,
    pub can_seek: bool,
    pub resting: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Testi {
    pub status: String,
    pub lines: Vec<Riga>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Riga {
    pub time_ms: i64,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct Timer {
    pub phase: String,
    pub running: bool,
    pub ends_at_ms: Option<i64>,
    pub remaining_ms: i64,
    pub duration_ms: i64,
    pub today_sessions: u32,
}

impl Default for Timer {
    fn default() -> Self {
        let m = 25 * 60_000;
        let phase = "idle".into();
        Self { phase, running: false, ends_at_ms: None, remaining_ms: m, duration_ms: m, today_sessions: 0 }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Compito {
    pub id: u64,
    pub title: String,
    pub done: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Evento {
    pub id: u64,
    pub title: String,
    pub date: String,
    pub start: Option<String>,
    pub end: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Avviso {
    pub id: u64,
    pub text: String,
    pub due_ms: i64,
}

#[derive(Debug)]
pub enum Notizia {
    Assente,
    Pronto,
    Musica(Musica),
    Copertina(Option<Arc<Pixel>>),
    Testi(Testi),
    Timer(Timer),
    /// Tutta la configurazione: per cambiarne una voce va rimandata intera.
    ConfigTimer(serde_json::Value),
    Compiti(Vec<Compito>),
    Eventi(Vec<Evento>),
    Avvisi(Vec<Avviso>),
}

pub fn notizia(interfaccia: &str, nome: &str, json: &str) -> Option<Notizia> {
    fn leggi<T: for<'a> Deserialize<'a>>(json: &str) -> Option<T> {
        serde_json::from_str(json).inspect_err(|e| eprintln!("trilands: risposta di Isle: {e}")).ok()
    }
    Some(match (interfaccia, nome) {
        (MUSICA, "NowPlaying") => Notizia::Musica(leggi(json)?),
        (MUSICA, "Lyrics") => Notizia::Testi(leggi(json)?),
        (TIMER, "State") => Notizia::Timer(leggi(json)?),
        (TIMER, "Config") => Notizia::ConfigTimer(leggi(json)?),
        (COMPITI, "Items") => Notizia::Compiti(leggi(json)?),
        (CALENDARIO, "Events") => Notizia::Eventi(leggi(json)?),
        (AVVISI, "Items") => Notizia::Avvisi(leggi(json)?),
        _ => return None,
    })
}

#[derive(Default)]
pub struct Isle {
    pub attivo: bool,
    pub musica: Musica,
    pub copertina: Option<Arc<Pixel>>,
    pub testi: Testi,
    pub timer: Timer,
    pub config: serde_json::Value,
    pub compiti: Vec<Compito>,
    pub eventi: Vec<Evento>,
    pub avvisi: Vec<Avviso>,
}

pub fn adesso_ms() -> i64 {
    Local::now().timestamp_millis()
}

impl Isle {
    pub fn applica(&mut self, n: Notizia) {
        match n {
            Notizia::Assente => *self = Self::default(),
            Notizia::Pronto => self.attivo = true,
            Notizia::Musica(m) => self.musica = m,
            Notizia::Copertina(c) => self.copertina = c,
            Notizia::Testi(t) => self.testi = t,
            Notizia::Timer(t) => self.timer = t,
            Notizia::ConfigTimer(c) => self.config = c,
            Notizia::Compiti(c) => self.compiti = c,
            Notizia::Eventi(e) => self.eventi = e,
            Notizia::Avvisi(a) => self.avvisi = a,
        }
    }

    /// Va mostrata nella pillola chiusa.
    pub fn musica_viva(&self) -> bool {
        self.musica.available && !self.musica.resting && self.musica.status != "Stopped"
    }

    pub fn suona(&self) -> bool {
        self.musica.available && self.musica.status == "Playing"
    }

    pub fn timer_vivo(&self) -> bool {
        self.timer.phase != "idle"
    }

    pub fn minuti(&self, chiave: &str) -> i64 {
        self.config.get(chiave).and_then(serde_json::Value::as_i64).unwrap_or(0)
    }

    pub fn del_giorno(&self, g: NaiveDate) -> impl Iterator<Item = &Evento> {
        let g = g.format("%Y-%m-%d").to_string();
        self.eventi.iter().filter(move |e| e.date == g)
    }
}

impl Musica {
    pub fn posizione_us(&self, adesso: i64) -> i64 {
        let mut p = self.position_us.max(0);
        if self.status == "Playing" {
            p += ((adesso - self.sampled_at_ms).max(0) as f64 * self.rate.max(0.0) * 1000.0) as i64;
        }
        if self.length_us > 0 { p.min(self.length_us) } else { p }
    }
}

impl Testi {
    /// La riga cantata ora, se il testo è sincronizzato.
    pub fn riga(&self, posizione_us: i64) -> Option<&str> {
        if self.status != "synced" {
            return None;
        }
        let n = self.lines.partition_point(|r| r.time_ms <= posizione_us / 1000);
        Some(self.lines.get(n.checked_sub(1)?)?.text.as_str())
    }
}

impl Timer {
    pub fn restano_ms(&self, adesso: i64) -> i64 {
        match self.ends_at_ms {
            Some(f) if self.running => (f - adesso).max(0),
            _ => self.remaining_ms.max(0),
        }
    }

    /// Quanto è passato, da 0 a 1.
    pub fn frazione(&self, adesso: i64) -> f64 {
        if self.duration_ms <= 0 {
            return 0.0;
        }
        (1.0 - self.restano_ms(adesso) as f64 / self.duration_ms as f64).clamp(0.0, 1.0)
    }
}

/// 3:07, 1:02:07.
pub fn durata(secondi: i64) -> String {
    let s = secondi.max(0);
    let (h, m, s) = (s / 3600, s / 60 % 60, s % 60);
    if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") }
}

/// Il conto alla rovescia arrotonda in su, così parte da 25:00 e finisce a 0:00.
pub fn alla_rovescia(ms: i64) -> String {
    durata((ms + 999) / 1000)
}

/// Le 42 caselle del mese di `g`, dal lunedì o dalla domenica.
pub fn mese(g: NaiveDate, da_domenica: bool) -> impl Iterator<Item = NaiveDate> {
    use chrono::Datelike;
    let primo = g.with_day(1).unwrap_or(g);
    let prima = if da_domenica {
        primo.weekday().num_days_from_sunday()
    } else {
        primo.weekday().num_days_from_monday()
    };
    (0..42).map(move |i| primo + chrono::Duration::days(i - i64::from(prima)))
}

pub fn oggi() -> NaiveDate {
    DateTime::<Local>::from(std::time::SystemTime::now()).date_naive()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn musica_e_testi() {
        let j = r#"{"available":true,"status":"Playing","title":"T","length_us":10000000,
                    "position_us":1000000,"sampled_at_ms":1000,"rate":1.0,"nuovo":1}"#;
        let Some(Notizia::Musica(m)) = notizia(MUSICA, "NowPlaying", j) else { panic!() };
        assert_eq!(m.posizione_us(3000), 3_000_000);
        assert_eq!(m.posizione_us(60_000), 10_000_000);
        let j = r#"{"track":"x","status":"synced","lines":[{"time_ms":0,"text":"a"},{"time_ms":2500,"text":"b"}]}"#;
        let Some(Notizia::Testi(t)) = notizia(MUSICA, "Lyrics", j) else { panic!() };
        assert_eq!((t.riga(2_000_000), t.riga(2_500_000)), (Some("a"), Some("b")));
        assert!(notizia(MUSICA, "NowPlaying", "{").is_none());
    }

    #[test]
    fn timer_e_mese() {
        let t = Timer { running: true, ends_at_ms: Some(60_000), duration_ms: 120_000, ..Timer::default() };
        assert_eq!((t.restano_ms(1), t.frazione(0)), (59_999, 0.5));
        assert_eq!((alla_rovescia(59_999), alla_rovescia(0), durata(3727)), ("1:00".into(), "0:00".into(), "1:02:07".into()));
        let g = NaiveDate::from_ymd_opt(2026, 12, 26).unwrap();
        assert_eq!(mese(g, false).next(), NaiveDate::from_ymd_opt(2026, 11, 30));
        assert_eq!(mese(g, true).next(), NaiveDate::from_ymd_opt(2026, 11, 29));
    }
}
