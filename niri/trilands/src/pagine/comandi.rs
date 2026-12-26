//! Disegno delle impostazioni rapide e della finestra che chiede la password.

use cairo::Context;

use super::{Dati, FORTE, Gesto, NORMALE, R, Tela, layout, r, sopra_colore};
use crate::polkit::{Accesso, Segreto};
use crate::rapide::ReteWifi;
use crate::stile::Stile;

const LARGA: f64 = 372.0;
const PAD: f64 = 16.0;
const TESTATA: f64 = 34.0;
const CURSORE: f64 = 38.0;
const TESSERA: f64 = 52.0;
const SPAZIO: f64 = 8.0;
const RIGA: f64 = 36.0;
const RIGHE: usize = 7;
const ERRORE: f64 = 24.0;
const MODULO: f64 = 118.0;

const LARGA_PASSWORD: f64 = 400.0;

#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Sezione {
    #[default]
    Casa,
    Wifi,
    Bluetooth,
    Uscite,
    Spegni,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Tasto {
    Wifi,
    Bluetooth,
    Profilo,
    Silenzio,
    Notte,
    Microfono,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Cursore {
    Volume,
    Luminosita,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Potere {
    Blocca,
    Sospendi,
    Esci,
    Riavvia,
    Spegni,
}

#[derive(Default)]
pub struct RapideAperte {
    pub sezione: Sezione,
    /// La rete di cui si sta scrivendo la password.
    pub password: Option<(ReteWifi, Segreto)>,
    /// La rete o il dispositivo che si sta collegando.
    pub attesa: Option<String>,
    pub errore: String,
    /// Riavvia e spegni vogliono due clic.
    pub conferma: Option<Potere>,
}

struct Tessera {
    tasto: Tasto,
    icona: &'static str,
    nome: &'static str,
    sotto: String,
    accesa: bool,
    apre: Option<Sezione>,
}

fn nome_profilo(p: &str) -> &str {
    match p {
        "power-saver" => "Risparmio",
        "balanced" => "Bilanciato",
        "performance" => "Prestazioni",
        altro => altro,
    }
}

fn si_no(si: bool) -> String {
    if si { "Attivo" } else { "Spento" }.into()
}

fn tessere(d: &Dati, a: &RapideAperte) -> Vec<Tessera> {
    let q = d.rapide;
    let mut v = Vec::new();
    if let Some(w) = &q.wifi {
        let sotto = match (&a.attesa, w.reti.iter().find(|r| r.attiva)) {
            _ if !w.acceso => "Spento".into(),
            (_, Some(r)) => r.nome.clone(),
            _ if w.attende => "Mi collego…".into(),
            _ => "Non collegato".into(),
        };
        let icona = if w.acceso { "wifi" } else { "wifi-spento" };
        v.push(Tessera { tasto: Tasto::Wifi, icona, nome: "Wi-Fi", sotto, accesa: w.acceso, apre: Some(Sezione::Wifi) });
    }
    if let Some(b) = &q.bluetooth {
        let mut connessi = b.dispositivi.iter().filter(|d| d.connesso);
        let sotto = match (connessi.next(), connessi.count()) {
            _ if !b.acceso => "Spento".into(),
            (None, _) => "Attivo".into(),
            (Some(d), 0) => d.nome.clone(),
            (Some(_), n) => format!("{} dispositivi", n + 1),
        };
        let icona = if b.acceso { "bluetooth" } else { "bluetooth-spento" };
        v.push(Tessera {
            tasto: Tasto::Bluetooth, icona, nome: "Bluetooth", sotto, accesa: b.acceso, apre: Some(Sezione::Bluetooth),
        });
    }
    if let Some((p, _)) = &q.profilo {
        let sotto = nome_profilo(p).to_owned();
        let accesa = p != "balanced";
        v.push(Tessera { tasto: Tasto::Profilo, icona: "potenza", nome: "Energia", sotto, accesa, apre: None });
    }
    if let Some(s) = q.silenzio {
        let sotto = si_no(s);
        v.push(Tessera { tasto: Tasto::Silenzio, icona: "campana", nome: "Non disturbare", sotto, accesa: s, apre: None });
    }
    if let Some(n) = q.notte {
        let sotto = si_no(n);
        v.push(Tessera { tasto: Tasto::Notte, icona: "luna", nome: "Luce notturna", sotto, accesa: n, apre: None });
    }
    if let Some(m) = q.microfono_muto {
        let icona = if m { "microfono-muto" } else { "microfono" };
        let sotto = if m { "Muto" } else { "Attivo" }.into();
        v.push(Tessera { tasto: Tasto::Microfono, icona, nome: "Microfono", sotto, accesa: !m, apre: None });
    }
    v
}

impl RapideAperte {
    pub(super) fn misura(&self, d: &Dati) -> (f64, f64) {
        let righe = |n: usize| RIGA * n.clamp(1, RIGHE) as f64;
        let corpo = match self.sezione {
            Sezione::Casa => {
                let cursori = usize::from(d.volume.is_some()) + usize::from(d.rapide.luminosita.is_some());
                let file = tessere(d, self).len().div_ceil(2) as f64;
                CURSORE * cursori as f64 + (TESSERA + SPAZIO) * file
            }
            Sezione::Wifi if self.password.is_some() => MODULO,
            Sezione::Wifi => righe(d.rapide.wifi.as_ref().map_or(0, |w| w.reti.len())),
            Sezione::Bluetooth => righe(d.rapide.bluetooth.as_ref().map_or(0, |b| b.dispositivi.len())),
            Sezione::Uscite => righe(d.rapide.uscite.len()),
            Sezione::Spegni => righe(4),
        };
        let errore = if self.errore.is_empty() { 0.0 } else { ERRORE };
        (LARGA, PAD + TESTATA + SPAZIO + corpo + errore + PAD - 4.0)
    }
}

fn messaggio(cr: &Context, st: &Stile, s: &str) -> pango::Layout {
    let l = layout(cr, st, s, 13.0, NORMALE);
    // il campo deve restare a schermo
    a_capo(&l, 5);
    l
}

/// Centrato nella finestra della password, su poche righe.
fn a_capo(l: &pango::Layout, righe: i32) {
    l.set_single_paragraph_mode(false);
    l.set_width(((LARGA_PASSWORD - 48.0) * f64::from(pango::SCALE)) as i32);
    l.set_wrap(pango::WrapMode::WordChar);
    l.set_alignment(pango::Alignment::Center);
    l.set_height(-righe);
    l.set_ellipsize(pango::EllipsizeMode::End);
}

pub(super) fn misura_password(cr: &Context, st: &Stile, a: &Accesso) -> (f64, f64) {
    let h = f64::from(messaggio(cr, st, &a.richiesta.messaggio).pixel_size().1);
    (LARGA_PASSWORD, 86.0 + h + 210.0)
}

impl Tela<'_> {
    pub(super) fn rapide(&mut self, a: &RapideAperte, d: &Dati, alto: f64, scorri: f64) -> R {
        self.testata(a, d)?;
        let y = PAD + TESTATA + SPAZIO;
        let errore = if a.errore.is_empty() { 0.0 } else { ERRORE };
        let area = r(PAD, y, LARGA - 2.0 * PAD, (alto - y - errore - PAD + 4.0).max(0.0));
        match a.sezione {
            Sezione::Casa => self.casa(a, d, y)?,
            Sezione::Wifi => match &a.password {
                Some((rete, s)) => self.modulo_wifi(rete, s, y)?,
                None => self.reti(a, d, area, scorri)?,
            },
            Sezione::Bluetooth => self.dispositivi(a, d, area, scorri)?,
            Sezione::Uscite => self.uscite(d, area, scorri)?,
            Sezione::Spegni => self.potere(a, area)?,
        }
        if !a.errore.is_empty() {
            let c = (self.st.urgente, 1.0);
            self.testo(&a.errore, LARGA / 2.0, alto - PAD - ERRORE / 2.0 + 6.0, 12.0, NORMALE, c, LARGA - 2.0 * PAD, 0.5);
        }
        Ok(())
    }

    fn testata(&mut self, a: &RapideAperte, d: &Dati) -> R {
        let cy = PAD + TESTATA / 2.0;
        let fine = LARGA - PAD;
        let chiaro = (self.st.testo, 1.0);
        if a.sezione == Sezione::Casa {
            let testo = match d.batteria {
                Some(b) if b.in_carica => format!("Batteria {}%, in carica", b.percento),
                Some(b) => format!("Batteria {}%", b.percento),
                None => "Impostazioni rapide".into(),
            };
            self.testo(&testo, PAD + 4.0, cy, 13.0, FORTE, chiaro, 200.0, 0.0);
            self.tondo("spegni", fine - 16.0, cy, 16.0, 15.0, 0.09, Some(Gesto::Sezione(Sezione::Spegni)))?;
            return self.tondo("lucchetto", fine - 56.0, cy, 16.0, 15.0, 0.09, Some(Gesto::Potere(Potere::Blocca)));
        }
        self.tondo("sinistra", PAD + 16.0, cy, 16.0, 12.0, 0.09, Some(Gesto::Sezione(Sezione::Casa)))?;
        let (titolo, acceso) = match a.sezione {
            Sezione::Wifi => ("Wi-Fi", d.rapide.wifi.as_ref().map(|w| (w.acceso, Tasto::Wifi))),
            Sezione::Bluetooth => ("Bluetooth", d.rapide.bluetooth.as_ref().map(|b| (b.acceso, Tasto::Bluetooth))),
            Sezione::Uscite => ("Uscita audio", None),
            Sezione::Casa | Sezione::Spegni => ("Spegni", None),
        };
        self.testo(titolo, PAD + 42.0, cy, 14.0, FORTE, chiaro, 200.0, 0.0);
        let Some((si, tasto)) = acceso else { return Ok(()) };
        // interruttore
        let z = r(fine - 40.0, cy - 11.0, 40.0, 22.0);
        let (c, alfa) = if si { (self.st.accento, 1.0) } else { (self.st.testo, 0.2) };
        self.pillola(z, 11.0, c, alfa)?;
        let x = if si { z.x + 21.0 } else { z.x + 3.0 };
        let pomello = if si { sopra_colore(self.st.accento) } else { self.st.testo };
        self.pillola(r(x, z.y + 3.0, 16.0, 16.0), 8.0, pomello, 1.0)?;
        self.zona(z, Gesto::Tasto(tasto));
        Ok(())
    }

    fn casa(&mut self, a: &RapideAperte, d: &Dati, mut y: f64) -> R {
        if let Some(v) = d.volume {
            let icona = if v.muto { "muto" } else { "volume" };
            let k = if v.muto { 0.0 } else { f64::from(v.percento) / 100.0 };
            let scelta = d.rapide.uscite.len() > 1;
            self.cursore(y, icona, k, Cursore::Volume, scelta)?;
            y += CURSORE;
        }
        if let Some(k) = d.rapide.luminosita {
            self.cursore(y, "sole", k, Cursore::Luminosita, false)?;
            y += CURSORE;
        }
        let w = (LARGA - 2.0 * PAD - SPAZIO) / 2.0;
        for (i, t) in tessere(d, a).into_iter().enumerate() {
            let z = r(PAD + (w + SPAZIO) * (i % 2) as f64, y + (TESSERA + SPAZIO) * (i / 2) as f64, w, TESSERA);
            self.tessera(z, t)?;
        }
        Ok(())
    }

    fn cursore(&mut self, y: f64, icona: &'static str, k: f64, quale: Cursore, scelta: bool) -> R {
        let cy = y + CURSORE / 2.0 - 3.0;
        let muto = (quale == Cursore::Volume).then_some(Gesto::Muto);
        if let Some(g) = muto {
            self.tondo(icona, PAD + 14.0, cy, 14.0, 16.0, 0.0, Some(g))?;
        } else {
            self.icona(icona, PAD + 14.0, cy, 16.0, (self.st.testo, 0.95))?;
        }
        let fine = LARGA - PAD - if scelta { 34.0 } else { 6.0 };
        let z = r(PAD + 38.0, cy - 3.0, fine - PAD - 38.0, 6.0);
        self.pillola(z, 3.0, self.st.testo, 0.18)?;
        let k = k.clamp(0.0, 1.0);
        self.pillola(r(z.x, z.y, (z.w * k).max(6.0), z.h), 3.0, self.st.accento, 1.0)?;
        self.pillola(r(z.x + z.w * k - 7.0, cy - 7.0, 14.0, 14.0), 7.0, self.st.testo, 1.0)?;
        // più alta del disegno, facile da prendere
        self.zona(r(z.x, cy - 14.0, z.w, 28.0), Gesto::Cursore(quale));
        if scelta {
            self.tondo("destra", LARGA - PAD - 12.0, cy, 12.0, 10.0, 0.0, Some(Gesto::Sezione(Sezione::Uscite)))?;
        }
        Ok(())
    }

    fn tessera(&mut self, z: super::Rett, t: Tessera) -> R {
        let g = Gesto::Tasto(t.tasto);
        let apre = t.apre.map(Gesto::Sezione);
        let (fondo, scritta) = if t.accesa {
            self.pillola(z, 16.0, self.st.accento, 1.0)?;
            (sopra_colore(self.st.accento), sopra_colore(self.st.accento))
        } else {
            self.pillola(z, 16.0, self.st.testo, 0.09)?;
            (self.st.testo, self.st.testo)
        };
        let freccia = if apre.is_some() { 34.0 } else { 0.0 };
        let corpo = r(z.x, z.y, z.w - freccia, z.h);
        if self.su(&g) {
            self.pillola(corpo, 16.0, fondo, 0.1)?;
        }
        let cy = z.y + z.h / 2.0;
        self.icona(t.icona, z.x + 24.0, cy, 18.0, (scritta, 1.0))?;
        let max = corpo.w - 44.0 - if apre.is_some() { 2.0 } else { 10.0 };
        self.testo(t.nome, z.x + 43.0, cy - 8.0, 12.5, FORTE, (scritta, 1.0), max, 0.0);
        self.testo(&t.sotto, z.x + 43.0, cy + 9.0, 11.0, NORMALE, (scritta, 0.75), max, 0.0);
        self.zona(corpo, g);
        if let Some(g) = apre {
            let q = r(z.x + z.w - freccia, z.y, freccia, z.h);
            if self.su(&g) {
                self.pillola(q, 16.0, fondo, 0.1)?;
            }
            self.pillola(r(q.x, z.y + 14.0, 1.0, z.h - 28.0), 0.5, scritta, 0.25)?;
            self.icona("destra", q.x + q.w / 2.0, cy, 11.0, (scritta, 0.8))?;
            self.zona(q, g);
        }
        Ok(())
    }

    /// Una riga di elenco: icona, nome, nota a destra.
    #[allow(clippy::too_many_arguments)]
    fn riga(&mut self, y: f64, icona: &'static str, forza: f64, nome: &str, nota: &str, scelta: bool, g: Gesto) -> R {
        let z = r(PAD, y, LARGA - 2.0 * PAD, RIGA - 2.0);
        if scelta {
            self.pillola(z, 12.0, self.st.testo, 0.1)?;
        }
        if self.su(&g) {
            self.pillola(z, 12.0, self.st.testo, 0.09)?;
        }
        let cy = z.y + z.h / 2.0;
        self.icona(icona, z.x + 18.0, cy, 15.0, (self.st.testo, forza))?;
        let w = if nota.is_empty() {
            0.0
        } else {
            self.testo(nota, z.x + z.w - 12.0, cy, 11.5, NORMALE, (self.st.testo, 0.65), 130.0, 1.0) + 10.0
        };
        let peso = if scelta { FORTE } else { NORMALE };
        self.testo(nome, z.x + 36.0, cy, 13.0, peso, (self.st.testo, 1.0), z.w - 48.0 - w, 0.0);
        self.zona(z, g);
        Ok(())
    }

    fn nulla(&self, y: f64, s: &str) -> R {
        self.testo(s, LARGA / 2.0, y + RIGA / 2.0, 13.0, NORMALE, (self.st.testo, 0.6), LARGA - 2.0 * PAD, 0.5);
        Ok(())
    }

    fn reti(&mut self, a: &RapideAperte, d: &Dati, area: super::Rett, scorri: f64) -> R {
        let Some(w) = d.rapide.wifi.as_ref() else { return self.nulla(area.y, "Nessuna scheda Wi-Fi") };
        if w.reti.is_empty() {
            return self.nulla(area.y, if w.acceso { "Cerco le reti…" } else { "Il Wi-Fi è spento" });
        }
        self.lista(area, RIGA, w.reti.len(), scorri, |t, i, y| {
            let x = &w.reti[i];
            let nota = match () {
                () if a.attesa.as_deref() == Some(&x.nome) => "Mi collego…",
                () if x.attiva => "Collegata",
                () if x.salvata => "Salvata",
                () if x.protetta => "Protetta",
                () => "Aperta",
            };
            let forza = 0.35 + 0.65 * f64::from(x.segnale.min(100)) / 100.0;
            t.riga(y, "wifi", forza, &x.nome, nota, x.attiva, Gesto::Rete(x.nome.clone()))
        })
    }

    fn dispositivi(&mut self, a: &RapideAperte, d: &Dati, area: super::Rett, scorri: f64) -> R {
        let Some(b) = d.rapide.bluetooth.as_ref() else { return self.nulla(area.y, "Nessun Bluetooth") };
        if b.dispositivi.is_empty() {
            return self.nulla(area.y, "Nessun dispositivo abbinato");
        }
        self.lista(area, RIGA, b.dispositivi.len(), scorri, |t, i, y| {
            let x = &b.dispositivi[i];
            let nota = match x.batteria {
                _ if a.attesa.as_deref() == Some(&x.nome) => "Un attimo…".into(),
                Some(p) if x.connesso => format!("{p}%"),
                _ if x.connesso => "Collegato".into(),
                _ => String::new(),
            };
            let forza = if x.connesso { 1.0 } else { 0.5 };
            t.riga(y, "bluetooth", forza, &x.nome, &nota, x.connesso, Gesto::Dispositivo(x.nome.clone()))
        })
    }

    fn uscite(&mut self, d: &Dati, area: super::Rett, scorri: f64) -> R {
        let u = &d.rapide.uscite;
        if u.is_empty() {
            return self.nulla(area.y, "Nessuna uscita audio");
        }
        self.lista(area, RIGA, u.len(), scorri, |t, i, y| {
            let nota = if u[i].attiva { "In uso" } else { "" };
            t.riga(y, "cassa", 1.0, &u[i].nome, nota, u[i].attiva, Gesto::Uscita(u[i].id))
        })
    }

    fn potere(&mut self, a: &RapideAperte, area: super::Rett) -> R {
        let voci = [
            ("luna", "Sospendi", Potere::Sospendi),
            ("esci", "Esci dalla sessione", Potere::Esci),
            ("azzera", "Riavvia", Potere::Riavvia),
            ("spegni", "Spegni", Potere::Spegni),
        ];
        for (i, (icona, nome, p)) in voci.into_iter().enumerate() {
            let sicuro = a.conferma == Some(p);
            let nota = if sicuro { "Clicca ancora" } else { "" };
            self.riga(area.y + RIGA * i as f64, icona, 1.0, nome, nota, sicuro, Gesto::Potere(p))?;
        }
        Ok(())
    }

    fn pulsante(&mut self, z: super::Rett, s: &str, pieno: bool, g: Option<Gesto>) -> R {
        let (c, a) = if pieno { (self.st.accento, 1.0) } else { (self.st.testo, 0.1) };
        let forza = if g.is_some() { 1.0 } else { 0.4 };
        self.pillola(z, z.h, c, a * forza)?;
        let scritta = if pieno { sopra_colore(c) } else { self.st.testo };
        if g.as_ref().is_some_and(|g| self.su(g)) {
            self.pillola(z, z.h, scritta, 0.12)?;
        }
        self.testo(s, z.x + z.w / 2.0, z.y + z.h / 2.0, 13.0, FORTE, (scritta, forza), z.w - 16.0, 0.5);
        if let Some(g) = g {
            self.zona(z, g);
        }
        Ok(())
    }

    fn modulo_wifi(&mut self, rete: &ReteWifi, s: &Segreto, y: f64) -> R {
        let w = LARGA - 2.0 * PAD;
        self.testo(&format!("Password di {}", rete.nome), PAD + 4.0, y + 10.0, 13.0, NORMALE, (self.st.testo, 0.85), w - 8.0, 0.0);
        self.campo(r(PAD, y + 26.0, w, 34.0), "lucchetto", &"•".repeat(s.lettere()), "Password")?;
        let m = (w - SPAZIO) / 2.0;
        self.pulsante(r(PAD, y + 72.0, m, 34.0), "Annulla", false, Some(Gesto::Annulla))?;
        let pronta = s.testo().len() >= 8;
        self.pulsante(r(PAD + m + SPAZIO, y + 72.0, m, 34.0), "Collega", true, pronta.then_some(Gesto::Conferma))
    }

    // ── La password di sistema ──────────────────────────────────────────────

    pub(super) fn password(&mut self, a: &Accesso, alto: f64) -> R {
        let cx = LARGA_PASSWORD / 2.0;
        self.icona("lucchetto", cx, 38.0, 24.0, (self.st.accento, 1.0))?;
        self.testo("Serve l'autorizzazione", cx, 66.0, 15.0, FORTE, (self.st.testo, 1.0), 340.0, 0.5);
        let l = messaggio(self.cr, self.st, &a.richiesta.messaggio);
        self.cr.move_to(24.0, 86.0);
        crate::disegno::colora(self.cr, self.st.testo, 0.85);
        pangocairo::functions::show_layout(self.cr, &l);

        let (x, w) = (24.0, LARGA_PASSWORD - 48.0);
        let y = alto - 210.0;
        self.testo(&a.richiesta.azione, cx, y + 14.0, 10.5, NORMALE, (self.st.testo, 0.45), w, 0.5);
        // con più amministratori, un clic passa al prossimo
        let utenti = &a.richiesta.utenti;
        let altri = utenti.len() > 1 && a.invito.is_some();
        let come = format!("Utente: {}{}", utenti[a.utente].0, if altri { "  ›" } else { "" });
        let z = r(cx - 110.0, y + 28.0, 220.0, 24.0);
        if altri {
            let su = self.su(&Gesto::Utente);
            self.pillola(z, 12.0, self.st.testo, if su { 0.14 } else { 0.07 })?;
            self.zona(z, Gesto::Utente);
        }
        self.testo(&come, cx, z.y + 12.0, 12.5, FORTE, (self.st.testo, 0.95), 200.0, 0.5);

        let (invito, scritto) = match &a.invito {
            None => ("Attendi…", String::new()),
            Some((t, nascosto)) => {
                let t = t.trim_end_matches([':', ' ']);
                let scritto = if *nascosto { "•".repeat(a.segreto.lettere()) } else { a.segreto.testo().to_owned() };
                (if t.is_empty() { "Password" } else { t }, scritto)
            }
        };
        self.campo(r(x, y + 62.0, w, 38.0), "lucchetto", &scritto, invito)?;
        let c = if a.errore { self.st.urgente } else { self.st.testo };
        let l = layout(self.cr, self.st, &a.avviso, 11.5, NORMALE);
        a_capo(&l, 2);
        self.cr.move_to(x, (y + 119.0 - f64::from(l.pixel_size().1) / 2.0).round());
        crate::disegno::colora(self.cr, c, 0.9);
        pangocairo::functions::show_layout(self.cr, &l);
        let m = (w - SPAZIO) / 2.0;
        self.pulsante(r(x, y + 138.0, m, 38.0), "Annulla", false, Some(Gesto::Annulla))?;
        let pronta = a.invito.is_some();
        self.pulsante(r(x + m + SPAZIO, y + 138.0, m, 38.0), "Autorizza", true, pronta.then_some(Gesto::Conferma))
    }
}
