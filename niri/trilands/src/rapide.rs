//! Le impostazioni rapide: Wi-Fi, Bluetooth, profilo energetico, luminosità,
//! notifiche, luce notturna, audio e spegnimento.
//!
//! Un solo thread fa tutto in fila, e solo su richiesta: a pannello chiuso non
//! gira nulla.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use calloop::channel::Sender;
use serde::Serialize;
use zbus::blocking::{Connection, connection};
use zbus::zvariant::{DynamicType, ObjectPath, OwnedObjectPath, OwnedValue, Value};

use crate::Messaggio;
use crate::polkit::Segreto;

const NM: &str = "org.freedesktop.NetworkManager";
const NM_DOVE: &str = "/org/freedesktop/NetworkManager";
const BLUEZ: &str = "org.bluez";
const LOGIN: &str = "org.freedesktop.login1";
const PROPRIETA: &str = "org.freedesktop.DBus.Properties";
/// Il nome nuovo e quello di prima di UPower 1.90.
const ENERGIA: [(&str, &str); 2] = [
    ("org.freedesktop.UPower.PowerProfiles", "/org/freedesktop/UPower/PowerProfiles"),
    ("net.hadess.PowerProfiles", "/net/hadess/PowerProfiles"),
];
const SILENZIO: &str = "do-not-disturb";

type Mappa = HashMap<String, OwnedValue>;

#[derive(Clone, PartialEq, Debug)]
pub struct ReteWifi {
    pub nome: String,
    pub segnale: u8,
    pub protetta: bool,
    /// 802.1X: servono più dati di una password.
    pub aziendale: bool,
    pub salvata: bool,
    pub attiva: bool,
    dispositivo: OwnedObjectPath,
    punto: OwnedObjectPath,
}

#[derive(Clone, PartialEq, Debug, Default)]
pub struct Wifi {
    pub acceso: bool,
    pub reti: Vec<ReteWifi>,
    /// La connessione è in corso.
    pub attende: bool,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Dispositivo {
    pub nome: String,
    pub connesso: bool,
    pub batteria: Option<u8>,
    dove: OwnedObjectPath,
}

#[derive(Clone, PartialEq, Debug, Default)]
pub struct Bluetooth {
    pub acceso: bool,
    pub dispositivi: Vec<Dispositivo>,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Uscita {
    pub id: u32,
    pub nome: String,
    pub attiva: bool,
}

/// `None`: su questo PC non c'è, e la voce non si mostra.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct Rapide {
    pub wifi: Option<Wifi>,
    pub bluetooth: Option<Bluetooth>,
    pub profilo: Option<(String, Vec<String>)>,
    pub luminosita: Option<f64>,
    pub silenzio: Option<bool>,
    pub notte: Option<bool>,
    pub microfono_muto: Option<bool>,
    pub uscite: Vec<Uscita>,
}

pub enum Comando {
    Leggi,
    CercaReti,
    AccendiWifi(bool),
    Connetti(Box<ReteWifi>, Option<Segreto>),
    Scollega,
    AccendiBluetooth(bool),
    Dispositivo(Dispositivo),
    Profilo(String),
    Luminosita(f64),
    Silenzio(bool),
    Notte(bool),
    Microfono,
    Uscita(u32),
    Blocca,
    Sospendi,
    Riavvia,
    Spegni,
}

/// Com'è finito un comando: errore e, se serve, la rete di cui richiedere la password.
pub struct Fine {
    pub errore: Option<String>,
    pub password: Option<Box<ReteWifi>>,
}

#[derive(Clone)]
struct Operaio {
    conn: Connection,
    tx: Sender<Messaggio>,
}

pub fn avvia(tx: Sender<Messaggio>) -> mpsc::Sender<Comando> {
    let (comandi, rx) = mpsc::channel::<Comando>();
    std::thread::spawn(move || {
        // il tempo di scrivere una password, se polkit la chiede
        let conn = connection::Builder::system().and_then(|b| b.method_timeout(Duration::from_secs(120)).build());
        let conn = match conn {
            Ok(c) => c,
            Err(e) => return eprintln!("trilands: niente impostazioni rapide, manca il D-Bus di sistema: {e}"),
        };
        let o = Operaio { conn, tx };
        let mut dopo: Option<Comando> = None;
        while let Some(c) = dopo.take().or_else(|| rx.recv().ok()) {
            // trascinando la luminosità conta solo l'ultimo valore
            if matches!(c, Comando::Luminosita(_))
                && let Ok(n) = rx.try_recv()
            {
                let nuova = matches!(n, Comando::Luminosita(_));
                dopo = Some(n);
                if nuova {
                    continue;
                }
            }
            match c {
                Comando::Luminosita(_) => o.finisci(c),
                // possono metterci mezzo minuto, o aspettare una password
                Comando::Connetti(..) | Comando::Dispositivo(_) | Comando::Sospendi | Comando::Riavvia
                | Comando::Spegni => {
                    let o = o.clone();
                    std::thread::spawn(move || {
                        o.finisci(c);
                        o.racconta();
                    });
                }
                _ => {
                    o.finisci(c);
                    o.racconta();
                }
            }
        }
    });
    comandi
}

fn spiega(e: &zbus::Error) -> String {
    match e {
        zbus::Error::MethodError(nome, _, _) if nome.contains("NotAuthorized") || nome.contains("PermissionDenied") => {
            "Non autorizzato".into()
        }
        zbus::Error::MethodError(nome, _, _) if nome.starts_with("org.bluez") => "Il dispositivo non risponde".into(),
        zbus::Error::Failure(s) => s.clone(),
        _ => "Non riuscito".into(),
    }
}

fn testo(m: &Mappa, k: &str) -> String {
    m.get(k).and_then(|v| <&str>::try_from(v).ok()).unwrap_or_default().to_owned()
}

fn vero(m: &Mappa, k: &str) -> bool {
    m.get(k).and_then(|v| bool::try_from(v).ok()) == Some(true)
}

fn numero(m: &Mappa, k: &str) -> u32 {
    m.get(k).and_then(|v| u32::try_from(v).ok()).unwrap_or(0)
}

fn percorso(m: &Mappa, k: &str) -> Option<OwnedObjectPath> {
    let p = <&ObjectPath>::try_from(m.get(k)?).ok()?;
    (p.as_str() != "/").then(|| p.to_owned().into())
}

fn percorsi(m: &Mappa, k: &str) -> Vec<OwnedObjectPath> {
    let v = m.get(k).and_then(|v| v.try_clone().ok());
    v.and_then(|v| Vec::<OwnedObjectPath>::try_from(v).ok()).unwrap_or_default()
}

fn uscita_di(cmd: &str, args: &[&str]) -> Option<String> {
    // PipeWire bloccato non deve bloccare anche il pannello
    let o = Command::new("timeout").args(["3", cmd]).args(args).stderr(Stdio::null()).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

fn lancia(cmd: &str, args: &[&str]) -> zbus::Result<()> {
    match Command::new(cmd).args(args).stdout(Stdio::null()).status() {
        Ok(s) if s.success() => Ok(()),
        Ok(_) => Err(zbus::Error::Failure(format!("{cmd} non è riuscito"))),
        Err(_) => Err(zbus::Error::Failure(format!("Manca {cmd}"))),
    }
}

fn esiste(cmd: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(cmd).is_file()))
}

/// Lo schermo del portatile: "firmware" è il più affidabile, poi "platform".
fn retro() -> Option<(String, f64, f64)> {
    let mut v: Vec<(u8, PathBuf)> = fs::read_dir("/sys/class/backlight")
        .ok()?
        .flatten()
        .map(|d| {
            let tipo = fs::read_to_string(d.path().join("type")).unwrap_or_default();
            let ordine = match tipo.trim() {
                "firmware" => 0,
                "platform" => 1,
                _ => 2,
            };
            (ordine, d.path())
        })
        .collect();
    v.sort();
    let p = &v.first()?.1;
    let n = |f: &str| fs::read_to_string(p.join(f)).ok()?.trim().parse::<f64>().ok();
    Some((p.file_name()?.to_string_lossy().into_owned(), n("brightness")?, n("max_brightness").filter(|m| *m > 0.0)?))
}

impl Operaio {
    fn racconta(&self) {
        let _ = self.tx.send(Messaggio::Rapide(Box::new(self.leggi())));
    }

    fn finisci(&self, c: Comando) {
        if matches!(c, Comando::Leggi | Comando::CercaReti) {
            let _ = self.esegui(c);
            return;
        }
        // una rete salvata che non si collega: forse la password è cambiata
        let rete = match &c {
            Comando::Connetti(r, _) if r.protetta && !r.aziendale => Some(r.clone()),
            _ => None,
        };
        let esito = self.esegui(c);
        if let Err(e) = &esito {
            eprintln!("trilands: impostazioni rapide: {e}");
        }
        let password = rete.filter(|_| esito.is_err());
        let _ = self.tx.send(Messaggio::RapideFatto(Fine { errore: esito.err().map(|e| spiega(&e)), password }));
    }

    fn chiama<B>(&self, chi: &str, dove: &str, i: &str, m: &str, b: &B) -> zbus::Result<zbus::Message>
    where
        B: Serialize + DynamicType,
    {
        self.conn.call_method(Some(chi), dove, Some(i), m, b)
    }

    fn tutte(&self, chi: &str, dove: &str, i: &str) -> zbus::Result<Mappa> {
        self.chiama(chi, dove, PROPRIETA, "GetAll", &i)?.body().deserialize()
    }

    fn metti(&self, chi: &str, dove: &str, i: &str, nome: &str, v: Value<'_>) -> zbus::Result<()> {
        self.chiama(chi, dove, PROPRIETA, "Set", &(i, nome, v)).map(|_| ())
    }

    // ── Lettura ─────────────────────────────────────────────────────────────

    fn leggi(&self) -> Rapide {
        let (uscite, _) = uscita_di("pw-dump", &[]).map(|j| audio(&j)).unwrap_or_default();
        let microfono = uscita_di("wpctl", &["get-volume", "@DEFAULT_AUDIO_SOURCE@"]);
        Rapide {
            wifi: self.wifi().ok().flatten(),
            bluetooth: self.bluetooth().ok().flatten(),
            profilo: self.profilo().map(|(_, _, a, tutti)| (a, tutti)),
            luminosita: retro().map(|(_, n, max)| n / max),
            silenzio: uscita_di("makoctl", &["mode"]).map(|m| m.lines().any(|r| r.trim() == SILENZIO)),
            notte: esiste("wlsunset").then(|| in_esecuzione("wlsunset").is_some()),
            microfono_muto: microfono.filter(|m| m.starts_with("Volume:")).map(|m| m.contains("[MUTED]")),
            uscite,
        }
    }

    fn wifi(&self) -> zbus::Result<Option<Wifi>> {
        let nm = self.tutte(NM, NM_DOVE, NM)?;
        let mut schede = Vec::new();
        for d in percorsi(&nm, "Devices") {
            let p = self.tutte(NM, d.as_str(), "org.freedesktop.NetworkManager.Device")?;
            // DeviceType 2 = Wi-Fi; sotto 20 non è gestita
            if numero(&p, "DeviceType") == 2 && (numero(&p, "State") >= 20 || !vero(&nm, "WirelessEnabled")) {
                schede.push((d, numero(&p, "State")));
            }
        }
        if schede.is_empty() {
            return Ok(None);
        }
        let mut w = Wifi { acceso: vero(&nm, "WirelessEnabled"), ..Wifi::default() };
        if !w.acceso {
            return Ok(Some(w));
        }
        let salvate: Vec<String> = self.salvate()?.into_iter().map(|(n, _)| n).collect();
        for (d, stato) in schede {
            // tra 40 e 90 si sta collegando
            w.attende |= (40..100).contains(&stato);
            let s = self.tutte(NM, d.as_str(), "org.freedesktop.NetworkManager.Device.Wireless")?;
            let attivo = percorso(&s, "ActiveAccessPoint").filter(|_| stato == 100);
            for punto in percorsi(&s, "AccessPoints") {
                // un punto di accesso può sparire tra una lettura e l'altra
                let Ok(p) = self.tutte(NM, punto.as_str(), "org.freedesktop.NetworkManager.AccessPoint") else {
                    continue;
                };
                let ssid = p.get("Ssid").and_then(|v| v.try_clone().ok());
                let ssid = ssid.and_then(|v| Vec::<u8>::try_from(v).ok()).unwrap_or_default();
                let nome = String::from_utf8_lossy(&ssid).into_owned();
                if nome.trim().is_empty() || String::from_utf8(ssid).is_err() {
                    continue;
                }
                let (wpa, rsn) = (numero(&p, "WpaFlags"), numero(&p, "RsnFlags"));
                w.reti.push(ReteWifi {
                    segnale: p.get("Strength").and_then(|v| u8::try_from(v).ok()).unwrap_or(0),
                    protetta: numero(&p, "Flags") & 1 != 0 || wpa | rsn != 0,
                    aziendale: (wpa | rsn) & 0x200 != 0,
                    salvata: salvate.contains(&nome),
                    attiva: attivo.as_ref() == Some(&punto),
                    nome,
                    dispositivo: d.clone(),
                    punto,
                });
            }
        }
        w.reti = una_per_nome(w.reti);
        Ok(Some(w))
    }

    /// (nome della rete, connessione) già configurate.
    fn salvate(&self) -> zbus::Result<Vec<(String, OwnedObjectPath)>> {
        const I: &str = "org.freedesktop.NetworkManager.Settings";
        let r = self.chiama(NM, "/org/freedesktop/NetworkManager/Settings", I, "ListConnections", &())?;
        let mut v = Vec::new();
        for c in r.body().deserialize::<Vec<OwnedObjectPath>>()? {
            let i = "org.freedesktop.NetworkManager.Settings.Connection";
            let Ok(m) = self.chiama(NM, c.as_str(), i, "GetSettings", &()) else { continue };
            let Ok(mut s) = m.body().deserialize::<HashMap<String, Mappa>>() else { continue };
            let ssid = s.get_mut("802-11-wireless").and_then(|w| w.remove("ssid"));
            if let Some(n) = ssid.and_then(|v| Vec::<u8>::try_from(v).ok()) {
                v.push((String::from_utf8_lossy(&n).into_owned(), c));
            }
        }
        Ok(v)
    }

    fn oggetti_bluez(&self) -> zbus::Result<HashMap<OwnedObjectPath, HashMap<String, Mappa>>> {
        self.chiama(BLUEZ, "/", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects", &())?.body().deserialize()
    }

    fn bluetooth(&self) -> zbus::Result<Option<Bluetooth>> {
        let mut b = Bluetooth::default();
        let mut adattatore = false;
        for (dove, i) in self.oggetti_bluez()? {
            if let Some(a) = i.get("org.bluez.Adapter1") {
                adattatore = true;
                b.acceso |= vero(a, "Powered");
            }
            if let Some(d) = i.get("org.bluez.Device1").filter(|d| vero(d, "Paired")) {
                let batteria = i.get("org.bluez.Battery1").and_then(|m| u8::try_from(m.get("Percentage")?).ok());
                b.dispositivi.push(Dispositivo {
                    nome: testo(d, "Alias"),
                    connesso: vero(d, "Connected"),
                    batteria,
                    dove,
                });
            }
        }
        b.dispositivi.sort_by_key(|d| (!d.connesso, d.nome.to_lowercase()));
        Ok(adattatore.then_some(b))
    }

    /// (servizio, percorso, attivo, disponibili)
    fn profilo(&self) -> Option<(&'static str, &'static str, String, Vec<String>)> {
        ENERGIA.iter().find_map(|(nome, dove)| {
            let mut m = self.tutte(nome, dove, nome).ok()?;
            let attivo = testo(&m, "ActiveProfile");
            let tutti = Vec::<Mappa>::try_from(m.remove("Profiles")?).ok()?;
            let tutti: Vec<String> = tutti.iter().map(|p| testo(p, "Profile")).collect();
            (!attivo.is_empty()).then_some((*nome, *dove, attivo, tutti))
        })
    }

    // ── Comandi ─────────────────────────────────────────────────────────────

    fn esegui(&self, c: Comando) -> zbus::Result<()> {
        match c {
            Comando::Leggi => Ok(()),
            Comando::CercaReti => {
                let nm = self.tutte(NM, NM_DOVE, NM)?;
                for d in percorsi(&nm, "Devices") {
                    // sulle schede che non sono Wi-Fi, o se ha appena cercato, dice di no
                    let i = "org.freedesktop.NetworkManager.Device.Wireless";
                    let _ = self.chiama(NM, d.as_str(), i, "RequestScan", &HashMap::<&str, Value<'_>>::new());
                }
                Ok(())
            }
            Comando::AccendiWifi(si) => self.metti(NM, NM_DOVE, NM, "WirelessEnabled", si.into()),
            Comando::Connetti(r, password) => self.connetti(&r, password),
            Comando::Scollega => {
                for r in self.wifi()?.into_iter().flat_map(|w| w.reti).filter(|r| r.attiva) {
                    let i = "org.freedesktop.NetworkManager.Device";
                    self.chiama(NM, r.dispositivo.as_str(), i, "Disconnect", &())?;
                }
                Ok(())
            }
            Comando::AccendiBluetooth(si) => {
                for (dove, i) in self.oggetti_bluez()? {
                    if i.contains_key("org.bluez.Adapter1") {
                        self.metti(BLUEZ, dove.as_str(), "org.bluez.Adapter1", "Powered", si.into())?;
                    }
                }
                Ok(())
            }
            Comando::Dispositivo(d) => {
                let m = if d.connesso { "Disconnect" } else { "Connect" };
                self.chiama(BLUEZ, d.dove.as_str(), "org.bluez.Device1", m, &()).map(|_| ())
            }
            Comando::Profilo(p) => match self.profilo() {
                Some((nome, dove, ..)) => self.metti(nome, dove, nome, "ActiveProfile", p.as_str().into()),
                None => Ok(()),
            },
            Comando::Luminosita(k) => {
                let Some((nome, _, max)) = retro() else { return Ok(()) };
                // mai a zero: su certi schermi è spento
                let n = (k.clamp(0.01, 1.0) * max).round().max(1.0) as u32;
                let i = "org.freedesktop.login1.Session";
                let b = ("backlight", nome, n);
                self.chiama(LOGIN, "/org/freedesktop/login1/session/auto", i, "SetBrightness", &b).map(|_| ())
            }
            Comando::Silenzio(si) => lancia("makoctl", &["mode", if si { "-a" } else { "-r" }, SILENZIO]),
            Comando::Notte(si) => notte(si),
            Comando::Microfono => lancia("wpctl", &["set-mute", "@DEFAULT_AUDIO_SOURCE@", "toggle"]),
            Comando::Uscita(id) => lancia("wpctl", &["set-default", &id.to_string()]),
            Comando::Blocca => blocca(),
            Comando::Sospendi => {
                // prima il blocco: al risveglio lo schermo non deve essere aperto
                blocca()?;
                self.login("Suspend")
            }
            Comando::Riavvia => self.login("Reboot"),
            Comando::Spegni => self.login("PowerOff"),
        }
    }

    fn login(&self, metodo: &str) -> zbus::Result<()> {
        // true: se serve, polkit può chiedere la password
        self.chiama(LOGIN, "/org/freedesktop/login1", "org.freedesktop.login1.Manager", metodo, &true).map(|_| ())
    }

    fn connetti(&self, r: &ReteWifi, password: Option<Segreto>) -> zbus::Result<()> {
        let salvata = self.salvate()?.into_iter().find(|(n, _)| *n == r.nome).map(|(_, c)| c);
        const CONNESSIONE: &str = "org.freedesktop.NetworkManager.Settings.Connection";
        const SICUREZZA: &str = "802-11-wireless-security";
        let nuova = salvata.is_none();
        let (connessione, attiva) = if let Some(c) = salvata {
            if let Some(p) = &password {
                // la password è cambiata: si aggiorna, senza creare un doppione
                let m = self.chiama(NM, c.as_str(), CONNESSIONE, "GetSettings", &())?;
                let mut dati = m.body().deserialize::<HashMap<String, Mappa>>()?;
                let chiave = Value::from(p.testo()).try_to_owned()?;
                dati.entry(SICUREZZA.into()).or_default().insert("psk".into(), chiave);
                self.chiama(NM, c.as_str(), CONNESSIONE, "Update", &dati)?;
            }
            let m = self.chiama(NM, NM_DOVE, NM, "ActivateConnection", &(&c, &r.dispositivo, &r.punto))?;
            let attiva = m.body().deserialize::<OwnedObjectPath>()?;
            (c, attiva)
        } else {
            let mut dati: HashMap<&str, HashMap<&str, Value<'_>>> = HashMap::new();
            if let Some(p) = &password {
                // il resto (nome, WPA2 o WPA3) lo ricava NetworkManager dal punto di accesso
                dati.insert(SICUREZZA, HashMap::from([("psk", Value::from(p.testo()))]));
            }
            let b = (dati, &r.dispositivo, &r.punto);
            let m = self.chiama(NM, NM_DOVE, NM, "AddAndActivateConnection", &b)?;
            m.body().deserialize::<(OwnedObjectPath, OwnedObjectPath)>()?
        };
        let mut attende = false;
        for _ in 0..90 {
            std::thread::sleep(Duration::from_millis(500));
            let stato = self
                .tutte(NM, attiva.as_str(), "org.freedesktop.NetworkManager.Connection.Active")
                .map(|p| numero(&p, "State"));
            attende = matches!(stato, Ok(0 | 1));
            if matches!(stato, Ok(2)) {
                return Ok(());
            }
            if !attende {
                break;
            }
        }
        if nuova && !attende {
            // password sbagliata: la rete non va tenuta tra quelle salvate
            let _ = self.chiama(NM, connessione.as_str(), CONNESSIONE, "Delete", &());
        }
        Err(zbus::Error::Failure(format!("Non mi collego a {}", r.nome)))
    }
}

fn blocca() -> zbus::Result<()> {
    if in_esecuzione("swaylock").is_some() {
        return Ok(());
    }
    // -f: torna solo quando lo schermo è bloccato
    lancia("swaylock", &["-f", "-c", "1b1d1c"])
}

fn in_esecuzione(nome: &str) -> Option<String> {
    let uid = rustix::process::getuid().as_raw().to_string();
    uscita_di("pgrep", &["-u", &uid, "-x", nome])
}

/// Colori caldi finché non si spegne, senza orari: per quelli c'è GNOME.
fn notte(si: bool) -> zbus::Result<()> {
    if let Some(p) = in_esecuzione("wlsunset") {
        if !si {
            for pid in p.split_whitespace() {
                let _ = lancia("kill", &[pid]);
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        return Ok(());
    }
    if si {
        let args = ["-t", "4000", "-T", "4001", "-S", "07:00", "-s", "19:00"];
        let no = || zbus::Error::Failure("Lo schermo non permette la luce notturna".into());
        let mut f = Command::new("wlsunset")
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| no())?;
        // se non può cambiare i colori esce subito
        std::thread::sleep(Duration::from_millis(400));
        if !matches!(f.try_wait(), Ok(None)) {
            return Err(no());
        }
        std::thread::spawn(move || f.wait());
    }
    Ok(())
}

/// Una voce per rete, col punto di accesso migliore: attiva, salvate, le altre.
fn una_per_nome(mut reti: Vec<ReteWifi>) -> Vec<ReteWifi> {
    reti.sort_by_key(|r| (!r.attiva, !r.salvata, 255 - r.segnale));
    let mut viste = Vec::new();
    reti.retain(|r| {
        let nuova = !viste.contains(&r.nome);
        if nuova {
            viste.push(r.nome.clone());
        }
        nuova
    });
    reti
}

/// (uscite audio, nome di quella predefinita) da pw-dump.
fn audio(json: &str) -> (Vec<Uscita>, String) {
    let Ok(serde_json::Value::Array(v)) = serde_json::from_str(json) else { return Default::default() };
    let predefinita = v
        .iter()
        .filter(|o| o["props"]["metadata.name"] == "default")
        .flat_map(|o| o["metadata"].as_array().into_iter().flatten())
        .find(|m| m["key"] == "default.audio.sink")
        .and_then(|m| m["value"]["name"].as_str())
        .unwrap_or_default()
        .to_owned();
    let mut uscite: Vec<Uscita> = v
        .iter()
        .filter(|o| o["info"]["props"]["media.class"] == "Audio/Sink")
        .filter_map(|o| {
            let p = &o["info"]["props"];
            let nome = p["node.name"].as_str()?;
            Some(Uscita {
                id: u32::try_from(o["id"].as_u64()?).ok()?,
                nome: p["node.description"].as_str().unwrap_or(nome).to_owned(),
                attiva: nome == predefinita,
            })
        })
        .collect();
    uscite.sort_by(|a, b| a.nome.cmp(&b.nome));
    (uscite, predefinita)
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn rete(nome: &str, segnale: u8, attiva: bool, salvata: bool) -> ReteWifi {
        let p = OwnedObjectPath::try_from("/x").unwrap();
        ReteWifi {
            nome: nome.into(), segnale, protetta: true, aziendale: false, salvata, attiva,
            dispositivo: p.clone(), punto: p,
        }
    }

    #[test]
    fn reti_senza_doppioni() {
        let v = una_per_nome(vec![
            rete("bar", 90, false, false),
            rete("casa", 80, false, true),
            rete("casa", 40, true, true),
            rete("zia", 10, false, true),
        ]);
        let v: Vec<_> = v.iter().map(|r| (r.nome.as_str(), r.segnale)).collect();
        assert_eq!(v, [("casa", 40), ("zia", 10), ("bar", 90)]);
    }

    #[test]
    fn uscite_di_pw_dump() {
        let j = r#"[{"id":31,"props":{"metadata.name":"default"},"metadata":[{"key":"default.audio.sink","value":{"name":"b"}}]},
            {"id":50,"info":{"props":{"media.class":"Audio/Sink","node.name":"a","node.description":"HDMI"}}},
            {"id":51,"info":{"props":{"media.class":"Audio/Sink","node.name":"b","node.description":"Casse"}}},
            {"id":52,"info":{"props":{"media.class":"Audio/Source","node.name":"c"}}},{"id":1,"info":null}]"#;
        let (u, _) = audio(j);
        assert_eq!(u, [
            Uscita { id: 51, nome: "Casse".into(), attiva: true },
            Uscita { id: 50, nome: "HDMI".into(), attiva: false },
        ]);
        assert!(audio("no").0.is_empty());
    }
}
