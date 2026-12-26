//! Tutto quello che passa dal D-Bus di sessione: le icone delle app
//! (StatusNotifierItem e i loro menù) e il servizio di Isle.
//!
//! Ogni richiesta è un compito a sé sull'esecutore di zbus: un'app bloccata non
//! ferma né la barra né le altre icone.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use calloop::channel::Sender;
use futures_lite::StreamExt;
use serde::Serialize;
use zbus::fdo::{DBusProxy, RequestNameFlags};
use zbus::message::{Header, Type};
use zbus::object_server::SignalEmitter;
use zbus::zvariant::{DynamicType, OwnedValue, Structure, Value};
use zbus::{Connection, MatchRule, MessageStream, interface};

use crate::Messaggio;
use crate::icone::{self, Pixel, Tema};
use crate::isle::{self, Notizia};
use crate::stile::Colore;

const OSSERVATORE: &str = "org.kde.StatusNotifierWatcher";
const VOCE: &str = "org.kde.StatusNotifierItem";
const MENU: &str = "com.canonical.dbusmenu";
const PROPRIETA: &str = "org.freedesktop.DBus.Properties";
/// Le icone sono di 18 pixel logici: il doppio basta anche agli schermi HiDPI.
const LATO: u32 = 36;

type Mappa = HashMap<String, OwnedValue>;

/// Un'icona nella barra.
#[derive(Clone, PartialEq, Debug)]
pub struct VoceVassoio {
    pub chiave: String,
    pub titolo: String,
    pub icona: Option<Arc<Pixel>>,
}

#[derive(Clone, PartialEq, Debug, Default)]
pub struct VoceMenu {
    pub id: i32,
    pub testo: String,
    pub attiva: bool,
    pub separatore: bool,
    /// Casella o scelta: Some(accesa).
    pub spunta: Option<bool>,
    pub sottomenu: Option<Vec<VoceMenu>>,
}

struct App {
    /// Nome unico sul bus: quello che sparisce quando l'app si chiude.
    nome: String,
    percorso: String,
    ordine: u64,
    pronta: bool,
    nascosta: bool,
    menu: Option<String>,
    solo_menu: bool,
    vista: VoceVassoio,
}

struct Interno {
    conn: Connection,
    tx: Mutex<Sender<Messaggio>>,
    app: Mutex<BTreeMap<String, App>>,
    contatore: Mutex<u64>,
    copertina: Mutex<String>,
    tema: Tema,
    tinta: Colore,
}

#[derive(Clone)]
pub struct Bus(Arc<Interno>);

fn blocca<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct Osservatore(Bus);

#[interface(name = "org.kde.StatusNotifierWatcher")]
impl Osservatore {
    async fn register_status_notifier_item(
        &self,
        servizio: String,
        #[zbus(header)] h: Header<'_>,
        #[zbus(signal_emitter)] e: SignalEmitter<'_>,
    ) {
        let Some(chi) = h.sender().map(|s| s.to_string()) else { return };
        // alcune app mandano il percorso dell'oggetto, altre un nome sul bus
        let percorso =
            if servizio.starts_with('/') { servizio } else { "/StatusNotifierItem".to_owned() };
        let chiave = format!("{chi}{percorso}");
        self.0.registra(&chiave, chi, percorso);
        let _ = Self::status_notifier_item_registered(&e, &chiave).await;
    }

    fn register_status_notifier_host(&self, _servizio: String) {}

    #[zbus(property)]
    fn registered_status_notifier_items(&self) -> Vec<String> {
        blocca(&self.0.0.app).keys().cloned().collect()
    }

    #[zbus(property)]
    fn is_status_notifier_host_registered(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn protocol_version(&self) -> i32 {
        0
    }

    #[zbus(signal)]
    async fn status_notifier_item_registered(e: &SignalEmitter<'_>, s: &str) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn status_notifier_item_unregistered(e: &SignalEmitter<'_>, s: &str) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn status_notifier_host_registered(e: &SignalEmitter<'_>) -> zbus::Result<()>;
}

impl Bus {
    pub fn avvia(tx: Sender<Messaggio>, tema: &str, tinta: Colore, isle: bool) -> zbus::Result<Self> {
        zbus::block_on(async {
            let conn = Connection::session().await?;
            let bus = Bus(Arc::new(Interno {
                conn: conn.clone(),
                tx: Mutex::new(tx),
                app: Mutex::default(),
                contatore: Mutex::default(),
                copertina: Mutex::default(),
                tema: Tema::leggi(tema),
                tinta,
            }));
            let dbus = DBusProxy::new(&conn).await?;
            let regole = [
                MatchRule::builder().msg_type(Type::Signal).interface(VOCE)?.build(),
                MatchRule::builder().msg_type(Type::Signal).interface(MENU)?.build(),
                MatchRule::builder()
                    .msg_type(Type::Signal)
                    .sender("org.freedesktop.DBus")?
                    .member("NameOwnerChanged")?
                    .build(),
                MatchRule::builder().msg_type(Type::Signal).sender(isle::SERVIZIO)?.build(),
            ];
            for r in regole {
                dbus.add_match_rule(r).await?;
            }
            let flusso = MessageStream::from(&conn);
            bus.compito(bus.clone().ascolta(flusso, isle));

            conn.object_server().at("/StatusNotifierWatcher", Osservatore(bus.clone())).await?;
            let modo = RequestNameFlags::ReplaceExisting | RequestNameFlags::DoNotQueue;
            if let Err(e) = conn.request_name_with_flags(OSSERVATORE, modo).await {
                eprintln!("trilands: niente icone delle app, {OSSERVATORE} è già di un altro programma: {e}");
            }
            if isle {
                bus.compito(bus.clone().isle_tutto());
            }
            Ok(bus)
        })
    }

    fn compito(&self, f: impl Future<Output = ()> + Send + 'static) {
        self.0.conn.executor().spawn(f, "trilands").detach();
    }

    fn manda(&self, m: Messaggio) {
        let _ = blocca(&self.0.tx).send(m);
    }

    /// Mai un'attesa qui dentro: la coda dei messaggi deve continuare a scorrere.
    async fn ascolta(self, mut flusso: MessageStream, isle: bool) {
        while let Some(m) = flusso.next().await {
            let Ok(m) = m else { continue };
            let h = m.header();
            if h.message_type() != Type::Signal {
                continue;
            }
            let testo = |s: Option<String>| s.unwrap_or_default();
            let interfaccia = testo(h.interface().map(ToString::to_string));
            let membro = testo(h.member().map(ToString::to_string));
            let chi = testo(h.sender().map(ToString::to_string));
            let percorso = testo(h.path().map(ToString::to_string));
            match (interfaccia.as_str(), membro.as_str()) {
                (VOCE, _) => self.aggiorna(format!("{chi}{percorso}")),
                (MENU, "LayoutUpdated" | "ItemsPropertiesUpdated") => {
                    let chiave = blocca(&self.0.app)
                        .iter()
                        .find(|(_, a)| a.nome == chi && a.menu.as_deref() == Some(&percorso))
                        .map(|(k, _)| k.clone());
                    if let Some(k) = chiave {
                        self.manda(Messaggio::MenuCambiato(k));
                    }
                }
                ("org.freedesktop.DBus", "NameOwnerChanged") => {
                    let Ok((nome, _, nuovo)) = m.body().deserialize::<(String, String, String)>() else {
                        continue;
                    };
                    if nuovo.is_empty() {
                        self.uscita(&nome);
                    }
                    if isle && nome == isle::SERVIZIO {
                        if nuovo.is_empty() {
                            self.manda(Messaggio::Isle(Notizia::Assente));
                        } else {
                            self.compito(self.clone().isle_tutto());
                        }
                    }
                }
                (PROPRIETA, "PropertiesChanged") if isle && percorso == isle::PERCORSO => {
                    if let Ok((i, p, _)) = m.body().deserialize::<(String, Mappa, Vec<String>)>() {
                        self.isle_proprieta(&i, p);
                    }
                }
                (isle::TIMER, "PhaseFinished") if isle => {
                    if let Ok((finita, _)) = m.body().deserialize::<(String, String)>() {
                        let t = if finita == "focus" { "Pausa!" } else { "Si riparte" };
                        let d = if finita == "focus" { "La sessione è finita." } else { "La pausa è finita." };
                        self.notifica(t, d);
                    }
                }
                _ => {}
            }
        }
    }

    async fn chiama<B>(&self, chi: &str, dove: &str, i: &str, m: &str, b: &B) -> zbus::Result<zbus::Message>
    where
        B: Serialize + DynamicType,
    {
        self.0.conn.call_method(Some(chi), dove, Some(i), m, b).await
    }

    // ── Icone ───────────────────────────────────────────────────────────────

    fn registra(&self, chiave: &str, nome: String, percorso: String) {
        let ordine = {
            let mut n = blocca(&self.0.contatore);
            *n += 1;
            *n
        };
        let vista =
            VoceVassoio { chiave: chiave.to_owned(), titolo: String::new(), icona: None };
        blocca(&self.0.app).entry(chiave.to_owned()).or_insert(App {
            nome,
            percorso,
            ordine,
            pronta: false,
            nascosta: false,
            menu: None,
            solo_menu: false,
            vista,
        });
        self.aggiorna(chiave.to_owned());
    }

    fn uscita(&self, nome: &str) {
        let tolte: Vec<String> = {
            let mut app = blocca(&self.0.app);
            let tolte = app.iter().filter(|(_, a)| a.nome == nome).map(|(k, _)| k.clone()).collect();
            app.retain(|_, a| a.nome != nome);
            tolte
        };
        if tolte.is_empty() {
            return;
        }
        self.pubblica();
        let bus = self.clone();
        self.compito(async move {
            if let Ok(e) = SignalEmitter::new(&bus.0.conn, "/StatusNotifierWatcher") {
                for k in tolte {
                    let _ = Osservatore::status_notifier_item_unregistered(&e, &k).await;
                }
            }
        });
    }

    fn pubblica(&self) {
        let mut v: Vec<_> = blocca(&self.0.app)
            .values()
            .filter(|a| a.pronta && !a.nascosta)
            .map(|a| (a.ordine, a.vista.clone()))
            .collect();
        v.sort_by_key(|(o, _)| *o);
        self.manda(Messaggio::Vassoio(v.into_iter().map(|(_, v)| v).collect()));
    }

    fn dove(&self, chiave: &str) -> Option<(String, String, Option<String>, bool)> {
        let app = blocca(&self.0.app);
        let a = app.get(chiave)?;
        Some((a.nome.clone(), a.percorso.clone(), a.menu.clone(), a.solo_menu))
    }

    /// Rilegge tutte le proprietà di un'icona.
    fn aggiorna(&self, chiave: String) {
        let Some((nome, percorso, ..)) = self.dove(&chiave) else { return };
        let bus = self.clone();
        self.compito(async move {
            let r = bus.chiama(&nome, &percorso, PROPRIETA, "GetAll", &VOCE).await;
            let mut p: Mappa = match r.and_then(|m| m.body().deserialize()) {
                Ok(p) => p,
                Err(e) => return eprintln!("trilands: icona di {nome} illeggibile: {e}"),
            };
            let mut t = |k: &str| testo(&mut p, k);
            let (id, titolo, stato, cartella) = (t("Id"), t("Title"), t("Status"), t("IconThemePath"));
            let (icona, avviso) = (t("IconName"), t("AttentionIconName"));
            let attenzione = stato == "NeedsAttention";
            let mut immagine = |nome: &str, pixmap: &str| {
                bus.0.tema.icona(nome, &cartella, LATO, bus.0.tinta).or_else(|| {
                    let v = Vec::<(i32, i32, Vec<u8>)>::try_from(p.remove(pixmap)?).ok()?;
                    icone::da_pixmap(v, LATO)
                })
            };
            let px = attenzione
                .then(|| immagine(&avviso, "AttentionIconPixmap"))
                .flatten()
                .or_else(|| immagine(&icona, "IconPixmap"));
            let menu = p
                .remove("Menu")
                .and_then(|v| zbus::zvariant::OwnedObjectPath::try_from(v).ok())
                .map(|m| m.to_string())
                .filter(|m| m != "/" && m != "/NO_DBUSMENU");
            let solo_menu = p.remove("ItemIsMenu").and_then(|v| bool::try_from(v).ok()) == Some(true);
            if let Some(a) = blocca(&bus.0.app).get_mut(&chiave) {
                a.pronta = true;
                a.nascosta = stato == "Passive";
                a.menu = menu;
                a.solo_menu = solo_menu;
                a.vista.titolo = if titolo.is_empty() { id } else { titolo };
                a.vista.icona = px.map(Arc::new);
            }
            bus.pubblica();
        });
    }

    /// Clic sinistro: l'azione dell'app o, se non ne ha una, il suo menù.
    pub fn attiva(&self, chiave: String, x: i32, y: i32) {
        let Some((nome, percorso, menu, solo_menu)) = self.dove(&chiave) else { return };
        if solo_menu && menu.is_some() {
            return self.apri_menu(chiave, x, y);
        }
        let bus = self.clone();
        self.compito(async move {
            if bus.chiama(&nome, &percorso, VOCE, "Activate", &(x, y)).await.is_err() && menu.is_some() {
                bus.apri_menu(chiave, x, y);
            }
        });
    }

    pub fn secondaria(&self, chiave: &str, x: i32, y: i32) {
        let Some((nome, percorso, ..)) = self.dove(chiave) else { return };
        let bus = self.clone();
        self.compito(async move {
            let _ = bus.chiama(&nome, &percorso, VOCE, "SecondaryActivate", &(x, y)).await;
        });
    }

    pub fn scorri(&self, chiave: &str, passi: i32) {
        let Some((nome, percorso, ..)) = self.dove(chiave) else { return };
        let bus = self.clone();
        self.compito(async move {
            let _ = bus.chiama(&nome, &percorso, VOCE, "Scroll", &(passi, "vertical")).await;
        });
    }

    /// Clic destro. Il menù arriva con `Messaggio::Menu`.
    pub fn apri_menu(&self, chiave: String, x: i32, y: i32) {
        let Some((nome, percorso, menu, _)) = self.dove(&chiave) else { return };
        let bus = self.clone();
        self.compito(async move {
            let Some(menu) = menu else {
                let _ = bus.chiama(&nome, &percorso, VOCE, "ContextMenu", &(x, y)).await;
                return;
            };
            bus.leggi_menu(chiave, &nome, &menu, 0, true).await;
            bus.evento(&nome, &menu, 0, "opened").await;
        });
    }

    /// Rilegge un menù già aperto; `sotto` è il sottomenù che si sta aprendo.
    pub fn rileggi_menu(&self, chiave: String, sotto: i32) {
        let Some((nome, _, Some(menu), _)) = self.dove(&chiave) else { return };
        let bus = self.clone();
        self.compito(async move { bus.leggi_menu(chiave, &nome, &menu, sotto, false).await });
    }

    async fn leggi_menu(&self, chiave: String, nome: &str, menu: &str, sotto: i32, nuovo: bool) {
        // qualche app non risponde ad AboutToShow: il menù c'è lo stesso
        if nuovo || sotto != 0 {
            let _ = self.chiama(nome, menu, MENU, "AboutToShow", &sotto).await;
        }
        let niente: &[&str] = &[];
        let r = self.chiama(nome, menu, MENU, "GetLayout", &(0i32, -1i32, niente)).await;
        type Nodo = (i32, Mappa, Vec<OwnedValue>);
        match r.and_then(|m| m.body().deserialize::<(u32, Nodo)>()) {
            Ok((_, (_, _, figli))) => {
                let voci = voci_menu(figli, 0, &mut 500);
                self.manda(Messaggio::Menu { chiave, voci, nuovo });
            }
            Err(e) => eprintln!("trilands: menù di {nome} illeggibile: {e}"),
        }
    }

    async fn evento(&self, nome: &str, menu: &str, id: i32, evento: &str) {
        let _ = self.chiama(nome, menu, MENU, "Event", &(id, evento, Value::from(0i32), 0u32)).await;
    }

    pub fn evento_menu(&self, chiave: &str, id: i32, evento: &'static str) {
        let Some((nome, _, Some(menu), _)) = self.dove(chiave) else { return };
        let bus = self.clone();
        self.compito(async move { bus.evento(&nome, &menu, id, evento).await });
    }

    // ── Isle ────────────────────────────────────────────────────────────────

    /// Chiede tutto lo stato; se il servizio è spento, il D-Bus lo avvia.
    async fn isle_tutto(self) {
        for i in isle::INTERFACCE {
            let r = self.chiama(isle::SERVIZIO, isle::PERCORSO, PROPRIETA, "GetAll", &i).await;
            match r.and_then(|m| m.body().deserialize::<Mappa>()) {
                Ok(p) => self.isle_proprieta(i, p),
                Err(e) => {
                    eprintln!("trilands: il servizio di Isle non risponde: {e}");
                    return self.manda(Messaggio::Isle(Notizia::Assente));
                }
            }
        }
        self.manda(Messaggio::Isle(Notizia::Pronto));
    }

    fn isle_proprieta(&self, interfaccia: &str, p: Mappa) {
        for (nome, v) in p {
            let Ok(json) = String::try_from(v) else { continue };
            let Some(n) = isle::notizia(interfaccia, &nome, &json) else { continue };
            if let Notizia::Musica(m) = &n {
                // la copertina si decodifica una volta sola per brano
                let quale = format!("{}\n{}", m.art_path, m.title);
                let nuova = std::mem::replace(&mut *blocca(&self.0.copertina), quale.clone()) != quale;
                if nuova {
                    let px = (!m.art_path.is_empty())
                        .then(|| icone::da_file(Path::new(&m.art_path), isle::LATO_COPERTINA))
                        .flatten();
                    self.manda(Messaggio::Isle(Notizia::Copertina(px.map(Arc::new))));
                }
            }
            self.manda(Messaggio::Isle(n));
        }
    }

    pub fn isle<B>(&self, interfaccia: &'static str, metodo: &'static str, b: B)
    where
        B: Serialize + DynamicType + Send + Sync + 'static,
    {
        let bus = self.clone();
        self.compito(async move {
            if let Err(e) = bus.chiama(isle::SERVIZIO, isle::PERCORSO, interfaccia, metodo, &b).await {
                eprintln!("trilands: Isle, {metodo}: {e}");
            }
        });
    }

    pub fn notifica(&self, titolo: &str, testo: &str) {
        const N: &str = "org.freedesktop.Notifications";
        let (bus, titolo, testo) = (self.clone(), titolo.to_owned(), testo.to_owned());
        self.compito(async move {
            let azioni: &[&str] = &[];
            let extra: HashMap<&str, Value<'_>> = HashMap::new();
            let b = ("Isle", 0u32, "alarm-symbolic", titolo, testo, azioni, extra, -1i32);
            if let Err(e) = bus.chiama(N, "/org/freedesktop/Notifications", N, "Notify", &b).await {
                eprintln!("trilands: notifica non mostrata: {e}");
            }
        });
    }
}

fn testo(p: &mut Mappa, k: &str) -> String {
    p.remove(k).and_then(|v| String::try_from(v).ok()).unwrap_or_default()
}

/// "_File" → "File", "a__b" → "a_b": il trattino basso segna la lettera rapida.
fn senza_mnemonico(s: &str) -> String {
    let mut esito = String::with_capacity(s.len());
    let mut c = s.chars();
    while let Some(x) = c.next() {
        if x == '_' {
            esito.extend(c.next());
        } else {
            esito.push(x);
        }
    }
    esito
}

fn voci_menu(figli: Vec<OwnedValue>, livello: u32, rimaste: &mut u32) -> Vec<VoceMenu> {
    let mut voci = Vec::new();
    for f in figli {
        if *rimaste == 0 || livello > 8 {
            break;
        }
        *rimaste -= 1;
        let mut v = Value::from(f);
        while let Value::Value(dentro) = v {
            v = *dentro;
        }
        let Ok(s) = Structure::try_from(v) else { continue };
        let Ok((id, mut p, sotto)) = <(i32, Mappa, Vec<OwnedValue>)>::try_from(s) else { continue };
        let vero = |p: &mut Mappa, k: &str| {
            p.remove(k).and_then(|v| bool::try_from(v).ok()).unwrap_or(true)
        };
        if !vero(&mut p, "visible") {
            continue;
        }
        let spunta = (!testo(&mut p, "toggle-type").is_empty()).then(|| {
            p.remove("toggle-state").and_then(|v| i32::try_from(v).ok()) == Some(1)
        });
        voci.push(VoceMenu {
            id,
            testo: senza_mnemonico(&testo(&mut p, "label")),
            attiva: vero(&mut p, "enabled"),
            separatore: testo(&mut p, "type") == "separator",
            spunta,
            sottomenu: (testo(&mut p, "children-display") == "submenu")
                .then(|| voci_menu(sotto, livello + 1, rimaste)),
        });
    }
    // niente separatori doppi, né in cima o in fondo
    voci.dedup_by(|a, b| a.separatore && b.separatore);
    if voci.first().is_some_and(|v| v.separatore) {
        voci.remove(0);
    }
    if voci.last().is_some_and(|v| v.separatore) {
        voci.pop();
    }
    voci
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nodo(id: i32, p: Vec<(&str, Value<'static>)>, figli: Vec<Value<'static>>) -> Value<'static> {
        let p: HashMap<String, Value<'static>> = p.into_iter().map(|(k, v)| (k.to_owned(), v)).collect();
        Value::Value(Box::new(Value::from((id, p, figli))))
    }

    #[test]
    fn menu_annidato() {
        let sep = || nodo(9, vec![("type", "separator".into())], vec![]);
        let v = vec![
            sep(),
            nodo(1, vec![("label", "_Apri a__b".into()), ("enabled", false.into())], vec![]),
            nodo(2, vec![("label", "no".into()), ("visible", false.into())], vec![]),
            sep(),
            sep(),
            nodo(
                3,
                vec![("label", "Altro".into()), ("children-display", "submenu".into())],
                vec![nodo(4, vec![("toggle-type", "checkmark".into()), ("toggle-state", 1i32.into())], vec![])],
            ),
        ];
        let v = v.into_iter().map(|x| OwnedValue::try_from(x).unwrap()).collect();
        let m = voci_menu(v, 0, &mut 500);
        assert_eq!(m.len(), 3);
        assert_eq!((m[0].testo.as_str(), m[0].attiva), ("Apri a_b", false));
        assert!(m[1].separatore);
        assert_eq!(m[2].sottomenu.as_ref().unwrap()[0].spunta, Some(true));
    }
}
