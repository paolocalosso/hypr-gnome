//! Barra a tre isole per niri. Disegna in memoria condivisa, senza GPU né
//! toolkit, e si sveglia solo quando cambia qualcosa.
//!
//! SIGUSR1: rilegge il volume; SIGUSR2: apre o chiude Isle sullo schermo attivo;
//! SIGWINCH: lo stesso con le impostazioni rapide (li mandano le scorciatoie in config.kdl).

mod bus;
mod disegno;
mod icone;
mod isle;
mod pagine;
mod pannello;
mod polkit;
mod rapide;
mod sistema;
mod stile;

use std::collections::VecDeque;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use calloop::channel::{self, Channel, Sender};
use calloop::signals::{Signal, Signals};
use calloop::timer::{TimeoutAction, Timer};
use calloop::{EventLoop, LoopHandle, LoopSignal, RegistrationToken};
use chrono::{Datelike, Local, Locale, Months, NaiveDate, Timelike};
use niri_ipc::state::{EventStreamState, EventStreamStatePart};
use niri_ipc::{Action, Event, Request, WorkspaceReferenceArg, socket::Socket};
use smithay_client_toolkit::compositor::{CompositorHandler, CompositorState, FrameCallbackData, Region};
use smithay_client_toolkit::dispatch2::Dispatch2;
use smithay_client_toolkit::output::{OutputHandler, OutputState};
use smithay_client_toolkit::reexports::calloop_wayland_source::WaylandSource;
use smithay_client_toolkit::reexports::client::{
    Connection, Proxy, QueueHandle,
    globals::registry_queue_init,
    protocol::{wl_keyboard, wl_output, wl_pointer, wl_seat, wl_shm, wl_surface},
};
use smithay_client_toolkit::reexports::protocols::wp::cursor_shape::v1::client::wp_cursor_shape_device_v1::{
    Shape, WpCursorShapeDeviceV1,
};
use smithay_client_toolkit::reexports::protocols::wp::viewporter::client::{
    wp_viewport::WpViewport, wp_viewporter::WpViewporter,
};
use smithay_client_toolkit::registry::{ProvidesRegistryState, RegistryState};
use smithay_client_toolkit::seat::keyboard::{
    KeyEvent, KeyboardHandler, Keysym, Modifiers, RawModifiers,
};
use smithay_client_toolkit::seat::pointer::cursor_shape::CursorShapeManager;
use smithay_client_toolkit::seat::pointer::{PointerEvent, PointerEventKind, PointerHandler};
use smithay_client_toolkit::seat::{Capability, SeatHandler, SeatState};
use smithay_client_toolkit::shell::WaylandSurface;
use smithay_client_toolkit::shell::wlr_layer::{
    Anchor, KeyboardInteractivity, Layer, LayerShell, LayerShellHandler, LayerSurface,
    LayerSurfaceConfigure,
};
use smithay_client_toolkit::shm::{Shm, ShmHandler, slot::SlotPool};
use smithay_client_toolkit::{delegate_registry, registry_handlers};
use wayland_protocols::ext::background_effect::v1::client::{
    ext_background_effect_manager_v1::ExtBackgroundEffectManagerV1 as GestoreSfocatura,
    ext_background_effect_surface_v1::ExtBackgroundEffectSurfaceV1 as Sfocatura,
};

use bus::{Bus, VoceMenu, VoceVassoio};
use disegno::{Azione, Punto, Rett, Segno, Vista};
use isle::{Isle, Notizia};
use pagine::comandi::{Cursore, Potere, RapideAperte, Sezione, Tasto};
use pagine::{Contenuto, Dati, Gesto, IsleAperta, MenuAperto, Pagina};
use pannello::{Molla, Pannello, Telo};
use polkit::{Accesso, Esito, Richiesta, Segreto};
use rapide::{Comando, Rapide};
use sistema::{Batteria, ComandoVolume, Rete, Volume};
use stile::Stile;

type Errore = Box<dyn std::error::Error>;

const TASTO_SINISTRO: u32 = 0x110;
const TASTO_DESTRO: u32 = 0x111;
const TASTO_CENTRALE: u32 = 0x112;
/// Tra la barra e il pannello, come in Isle.
const STACCO: f64 = 6.0;
/// Quanto si può stare fuori da Isle prima che si richiuda.
const USCITA: Duration = Duration::from_millis(300);
/// Le barrette della musica: ogni passo ridisegna lo schermo, meglio pochi.
/// Ogni quanto si rileggono le impostazioni rapide mentre sono aperte.
const PASSO_RAPIDE: Duration = Duration::from_secs(3);
const PASSO_BARRE: Duration = Duration::from_millis(160);

enum Messaggio {
    Niri(Box<Event>),
    NiriFinito,
    Volume(Option<Volume>),
    Vassoio(Vec<VoceVassoio>),
    Menu { chiave: String, voci: Vec<VoceMenu>, nuovo: bool },
    MenuCambiato(String),
    Isle(Notizia),
    Rapide(Box<Rapide>),
    RapideFatto(rapide::Fine),
    Polkit(polkit::Notizia),
}

struct Barra {
    uscita: wl_output::WlOutput,
    nome: Option<String>,
    layer: LayerSurface,
    sfocatura: Option<Sfocatura>,
    larghezza: u32,
    scala: i32,
    /// L'isola centrale: da lì si apre Isle.
    pillola: Rett,
    zone: Vec<(Rett, Azione)>,
    puntatore: Option<(f64, f64)>,
    vista: Option<Vista>,
}

struct App {
    registro: RegistryState,
    sedi: SeatState,
    uscite: OutputState,
    compositore: CompositorState,
    layer_shell: LayerShell,
    shm: Shm,
    pool: SlotPool,
    gestore_sfocatura: Option<GestoreSfocatura>,
    gestore_cursore: Option<CursorShapeManager>,
    puntatore: Option<(wl_pointer::WlPointer, Option<WpCursorShapeDeviceV1>)>,
    barre: Vec<Barra>,
    stile: Stile,
    lingua: Locale,
    niri: EventStreamState,
    volume: Option<Volume>,
    batteria: Option<Batteria>,
    rete: Rete,
    comandi_volume: mpsc::Sender<ComandoVolume>,
    scorrimento: f64,
    uscita_ciclo: LoopSignal,
    ciclo: LoopHandle<'static, App>,
    qh: QueueHandle<App>,
    viewporter: Option<WpViewporter>,
    tastiera: Option<wl_keyboard::WlKeyboard>,
    ctrl: bool,
    bus: Option<Bus>,
    vassoio: Vec<VoceVassoio>,
    isle: Isle,
    avvisati: Vec<u64>,
    barrette: [f64; 4],
    ultima_pagina: Pagina,
    pannello: Option<Pannello>,
    /// La barra e il punto da cui è stato chiesto un menù, finché non arriva.
    menu_atteso: Option<(String, wl_output::WlOutput, f64)>,
    apri_isle: Option<(Instant, wl_output::WlOutput)>,
    chiudi_isle: Option<Instant>,
    sveglia: Option<(Instant, RegistrationToken)>,
    ultimo_giro: Option<Instant>,
    tx: Sender<Messaggio>,
    rapide: Rapide,
    comandi_rapide: mpsc::Sender<Comando>,
    /// Quando rileggerle; niente se una lettura è già in corso.
    rileggi_rapide: Option<Instant>,
    /// Le password chieste mentre se ne scrive un'altra.
    richieste: VecDeque<Richiesta>,
    conversazioni: u64,
}

fn main() -> Result<(), Errore> {
    let mut ciclo: EventLoop<'static, App> = EventLoop::try_new()?;
    // prima dei thread: ereditano la maschera, e il segnale arriva solo qui
    let segnali = Signals::new(&[Signal::SIGUSR1, Signal::SIGUSR2, Signal::SIGWINCH])?;

    let conn = Connection::connect_to_env()?;
    let (globali, coda) = registry_queue_init(&conn)?;
    let qh = coda.handle();
    WaylandSource::new(conn, coda).insert(ciclo.handle()).map_err(|e| e.error)?;

    let (tx, rx): (Sender<Messaggio>, Channel<Messaggio>) = channel::channel();
    ascolta_niri(tx.clone())?;
    let comandi_volume = servizio_volume(tx.clone());
    ciclo.handle().insert_source(rx, |e, (), app| {
        if let channel::Event::Msg(m) = e {
            app.messaggio(m);
        }
    }).map_err(|e| e.error)?;
    ciclo.handle().insert_source(segnali, |e, (), app| {
        match e.signal() {
            Signal::SIGUSR2 => app.scorciatoia_isle(),
            Signal::SIGWINCH => app.scorciatoia_rapide(),
            _ => app.chiedi_volume(ComandoVolume::Leggi),
        }
    }).map_err(|e| e.error)?;

    let shm = Shm::bind(&globali, &qh)?;
    let stile = Stile::leggi();
    let comandi_rapide = rapide::avvia(tx.clone());
    polkit::avvia(tx.clone());
    let bus = Bus::avvia(tx.clone(), &stile.icone, stile.testo, stile.isle)
        .inspect_err(|e| eprintln!("trilands: niente D-Bus, quindi niente icone né Isle: {e}"))
        .ok();
    let mut app = App {
        registro: RegistryState::new(&globali),
        sedi: SeatState::new(&globali, &qh),
        uscite: OutputState::new(&globali, &qh),
        compositore: CompositorState::bind(&globali, &qh)?,
        layer_shell: LayerShell::bind(&globali, &qh)?,
        pool: SlotPool::new(4096, &shm)?,
        shm,
        gestore_sfocatura: stile.blur.then(|| globali.bind(&qh, 1..=1, SenzaEventi).ok()).flatten(),
        gestore_cursore: CursorShapeManager::bind(&globali, &qh).ok(),
        puntatore: None,
        barre: Vec::new(),
        stile,
        lingua: lingua(),
        niri: EventStreamState::default(),
        volume: None,
        batteria: sistema::batteria(),
        rete: sistema::rete(),
        comandi_volume,
        scorrimento: 0.0,
        uscita_ciclo: ciclo.get_signal(),
        ciclo: ciclo.handle(),
        viewporter: globali.bind(&qh, 1..=1, SenzaEventi).ok(),
        qh,
        tastiera: None,
        ctrl: false,
        bus,
        vassoio: Vec::new(),
        isle: Isle::default(),
        avvisati: Vec::new(),
        barrette: [0.45, 1.0, 0.7, 0.35],
        ultima_pagina: Pagina::Musica,
        pannello: None,
        menu_atteso: None,
        apri_isle: None,
        chiudi_isle: None,
        sveglia: None,
        ultimo_giro: None,
        tx,
        rapide: Rapide::default(),
        comandi_rapide,
        rileggi_rapide: None,
        richieste: VecDeque::new(),
        conversazioni: 0,
    };
    app.riarma();
    ciclo.run(None, &mut app, |_| {})?;
    Ok(())
}

/// "it_IT.UTF-8" → it_IT, da LC_ALL, LC_TIME o LANG.
fn lingua() -> Locale {
    ["LC_ALL", "LC_TIME", "LANG"]
        .iter()
        .find_map(|v| std::env::var(v).ok().filter(|s| !s.is_empty()))
        .and_then(|s| Locale::try_from(s.split(['.', '@']).next()?).ok())
        .unwrap_or(Locale::POSIX)
}

fn ascolta_niri(tx: Sender<Messaggio>) -> Result<(), Errore> {
    let mut socket = Socket::connect()?;
    socket.send(Request::EventStream)??;
    std::thread::Builder::new().name("niri".into()).spawn(move || {
        let mut leggi = socket.read_events();
        while let Ok(e) = leggi() {
            if tx.send(Messaggio::Niri(Box::new(e))).is_err() {
                return;
            }
        }
        let _ = tx.send(Messaggio::NiriFinito);
    })?;
    Ok(())
}

/// wpctl può metterci del tempo (PipeWire che parte): mai nel ciclo principale.
fn servizio_volume(tx: Sender<Messaggio>) -> mpsc::Sender<ComandoVolume> {
    let (comandi, rx) = mpsc::channel::<ComandoVolume>();
    std::thread::spawn(move || {
        let mut dopo = None;
        while let Some(c) = dopo.take().or_else(|| rx.recv().ok()) {
            // trascinando il cursore conta solo l'ultimo valore
            if matches!(c, ComandoVolume::Metti(_))
                && let Ok(n) = rx.try_recv()
            {
                let nuovo = matches!(n, ComandoVolume::Metti(_));
                dopo = Some(n);
                if nuovo {
                    continue;
                }
            }
            if tx.send(Messaggio::Volume(sistema::volume(&c))).is_err() {
                return;
            }
        }
    });
    comandi
}

impl App {
    fn messaggio(&mut self, m: Messaggio) {
        match m {
            Messaggio::Niri(e) => {
                self.niri.apply(*e);
            }
            Messaggio::NiriFinito => self.uscita_ciclo.stop(),
            // mentre si trascina comanda il cursore
            Messaggio::Volume(_) if self.trascina(Cursore::Volume) => {}
            Messaggio::Volume(v) => self.volume = v,
            Messaggio::Rapide(r) => {
                let luce = self.rapide.luminosita;
                self.rapide = *r;
                if self.trascina(Cursore::Luminosita) {
                    self.rapide.luminosita = luce;
                }
                self.rileggi_rapide = self.rapide_aperte().is_some().then(|| Instant::now() + PASSO_RAPIDE);
                self.rimisura();
            }
            Messaggio::RapideFatto(f) => self.rapide_fatto(f),
            Messaggio::Polkit(n) => self.polkit(n),
            Messaggio::Vassoio(v) => {
                self.vassoio = v;
                // l'app si è chiusa col suo menù aperto
                if let Some(c) = self.menu_aperto()
                    && !self.vassoio.iter().any(|a| a.chiave == c)
                {
                    self.chiudi();
                }
            }
            Messaggio::Menu { chiave, voci, nuovo } => self.arriva_menu(chiave, voci, nuovo),
            Messaggio::MenuCambiato(k) => {
                if self.menu_aperto() == Some(k.as_str())
                    && let Some(b) = &self.bus
                {
                    b.rileggi_menu(k, 0);
                }
            }
            Messaggio::Isle(n) => {
                if matches!(n, Notizia::Pronto) {
                    // un isled appena partito non sa cosa vogliamo
                    self.comanda(isle::MUSICA, "SetLyrics", self.stile.isle_testi);
                    self.osserva_musica();
                }
                self.isle.applica(n);
            }
        }
        self.aggiorna();
        self.riarma();
    }

    fn chiedi_volume(&self, c: ComandoVolume) {
        let _ = self.comandi_volume.send(c);
    }

    /// Ogni risveglio a tempo passa da qui.
    fn battito(&mut self) {
        let adesso = Instant::now();
        if self.ultimo_giro.is_none_or(|u| adesso - u >= Duration::from_secs(9)) {
            self.ultimo_giro = Some(adesso);
            self.batteria = sistema::batteria();
            self.rete = sistema::rete();
            if Local::now().second() < 10 {
                self.chiedi_volume(ComandoVolume::Leggi);
            }
            self.promemoria_scaduti();
        }
        if self.isle.suona() {
            self.barrette = self.barrette.map(|b| {
                // passi casuali, ma mai fermi in cima o in fondo
                let b = b + (caso() - 0.5) * 0.7;
                if (0.2..=1.0).contains(&b) { b } else { 0.25 + caso() * 0.6 }
            });
        }
        if let Some((quando, uscita)) = self.apri_isle.clone()
            && adesso >= quando
        {
            self.apri_isle = None;
            self.apri_isle(&uscita, false);
        }
        if self.chiudi_isle.is_some_and(|q| adesso >= q) {
            self.chiudi_isle = None;
            self.chiudi();
        }
        if self.rileggi_rapide.is_some_and(|q| adesso >= q) {
            self.rileggi_rapide = None;
            if self.rapide_aperte().is_some() {
                self.rapida(Comando::Leggi);
            }
        }
        self.aggiorna();
    }

    /// Mette la sveglia al prossimo momento in cui cambia qualcosa.
    fn riarma(&mut self) {
        let ora = Local::now();
        let ms = |n: u32| Duration::from_millis(u64::from(n));
        let al_secondo = ms(1000 - ora.nanosecond() / 1_000_000 % 1000);
        let al_minuto = Duration::from_secs(u64::from(59 - ora.second().min(59))) + al_secondo;
        let mut attesa = al_minuto.min(Duration::from_secs(10));
        if self.isle.timer.running || matches!(&self.pannello, Some(p) if matches!(p.contenuto, Contenuto::Isle(_))) {
            attesa = attesa.min(al_secondo);
        }
        if self.isle.suona() && self.isle.musica_viva() {
            attesa = attesa.min(PASSO_BARRE);
        }
        let adesso = Instant::now();
        let mut quando = if self.ultimo_giro.is_none() { adesso } else { adesso + attesa };
        for q in [self.apri_isle.as_ref().map(|a| a.0), self.chiudi_isle, self.rileggi_rapide].into_iter().flatten() {
            quando = quando.min(q);
        }
        if let Some((gia, token)) = self.sveglia.take() {
            // una sveglia che suona prima va bene: riarmerà lei
            if gia <= quando && gia > adesso {
                self.sveglia = Some((gia, token));
                return;
            }
            self.ciclo.remove(token);
        }
        let esito = self.ciclo.insert_source(Timer::from_deadline(quando), |_, (), app| {
            app.sveglia = None;
            app.battito();
            app.riarma();
            TimeoutAction::Drop
        });
        self.sveglia = esito.ok().map(|t| (quando, t));
    }

    fn comanda<B>(&self, interfaccia: &'static str, metodo: &'static str, b: B)
    where
        B: serde::Serialize + zbus::zvariant::DynamicType + Send + Sync + 'static,
    {
        if let Some(bus) = &self.bus {
            bus.isle(interfaccia, metodo, b);
        }
    }

    fn promemoria_scaduti(&mut self) {
        let adesso = isle::adesso_ms();
        self.avvisati.retain(|id| self.isle.avvisi.iter().any(|a| a.id == *id));
        for a in self.isle.avvisi.iter().filter(|a| a.due_ms <= adesso) {
            if !self.avvisati.contains(&a.id) {
                self.avvisati.push(a.id);
                if let Some(b) = &self.bus {
                    b.notifica("Promemoria", &a.text);
                    b.isle(isle::AVVISI, "Dismiss", a.id);
                }
            }
        }
    }

    /// Cosa mostra la pillola di Isle: a sinistra l'attività, a destra il resto.
    fn segni(&self) -> [Option<Segno>; 2] {
        if !self.stile.isle {
            return [None, None];
        }
        let adesso = isle::adesso_ms();
        let t = &self.isle.timer;
        let pausa = t.phase.ends_with("break");
        let anello = Segno::Anello((t.frazione(adesso) * 200.0).round() / 200.0, pausa);
        match (self.isle.musica_viva(), self.isle.timer_vivo()) {
            (true, timer) => [
                Some(Segno::Copertina(self.isle.copertina.clone())),
                Some(if timer { anello } else { Segno::Barre(self.barrette, !self.isle.suona()) }),
            ],
            (false, true) => [Some(anello), Some(Segno::Testo(isle::alla_rovescia(t.restano_ms(adesso))))],
            _ => [None, None],
        }
    }

    fn vista(&self, b: &Barra) -> Vista {
        let finestre = &self.niri.windows.windows;
        let mut ws: Vec<_> = self
            .niri
            .workspaces
            .workspaces
            .values()
            .filter(|w| w.output.is_some() && w.output == b.nome)
            .collect();
        ws.sort_by_key(|w| w.idx);
        let titolo = ws
            .iter()
            .find(|w| w.is_active)
            .and_then(|w| finestre.get(&w.active_window_id?)?.title.clone())
            .unwrap_or_default();
        Vista {
            punti: ws
                .iter()
                .map(|w| Punto {
                    id: w.id,
                    attivo: w.is_active,
                    urgente: w.is_urgent,
                    occupato: finestre.values().any(|f| f.workspace_id == Some(w.id)),
                })
                .collect(),
            titolo,
            orologio: Local::now().format_localized("%a %-d %b  %H:%M", self.lingua).to_string(),
            segni: self.segni(),
            vassoio: self.vassoio.clone(),
            rete: self.rete,
            volume: self.volume,
            batteria: self.batteria,
            sopra: b.puntatore.and_then(|p| zona(&b.zone, p)),
        }
    }

    fn aggiorna(&mut self) {
        self.ridisegna_pannello();
        for i in 0..self.barre.len() {
            let vista = self.vista(&self.barre[i]);
            if self.barre[i].vista.as_ref() != Some(&vista)
                && let Err(e) = self.ridisegna(i, vista)
            {
                eprintln!("trilands: disegno non riuscito: {e}");
            }
        }
    }

    fn ridisegna(&mut self, i: usize, vista: Vista) -> Result<(), Errore> {
        let b = &mut self.barre[i];
        if b.larghezza == 0 {
            return Ok(()); // non ancora configurata
        }
        let altezza = self.stile.altezza.ceil();
        let (w, h) = (b.larghezza as i32 * b.scala, altezza as i32 * b.scala);
        let mut immagine = cairo::ImageSurface::create(cairo::Format::ARgb32, w, h)?;
        let esito = {
            let cr = cairo::Context::new(&immagine)?;
            cr.scale(f64::from(b.scala), f64::from(b.scala));
            disegno::disegna(&cr, f64::from(b.larghezza), &vista, &self.stile)?
        };
        let passo = immagine.stride();
        let (buffer, tela) = self.pool.create_buffer(w, h, passo, wl_shm::Format::Argb8888)?;
        let dati = immagine.data()?;
        tela[..dati.len()].copy_from_slice(&dati);

        let superficie = b.layer.wl_surface();
        // clic e blur solo sulle isole: gli spazi in mezzo sono della scrivania
        let regione = Region::new(&self.compositore)?;
        for (r, raggi) in &esito.isole {
            for (x, y, w, h) in disegno::regione(*r, *raggi) {
                regione.add(x, y, w, h);
            }
        }
        let clic = Region::new(&self.compositore)?;
        for (r, _) in &esito.isole {
            clic.add(r.x as i32, 0, r.w as i32, altezza as i32);
        }
        superficie.set_input_region(Some(clic.wl_region()));
        if let Some(s) = &b.sfocatura {
            s.set_blur_region(Some(regione.wl_region()));
        }
        superficie.set_buffer_scale(b.scala);
        superficie.damage_buffer(0, 0, w, h);
        buffer.attach_to(superficie)?;
        b.layer.commit();
        b.pillola = esito.isole[1].0;
        b.zone = esito.zone;
        b.vista = Some(vista);
        Ok(())
    }

    fn esegui(&self, a: Action) {
        let r = Socket::connect().and_then(|mut s| s.send(Request::Action(a)));
        if let Err(e) = r {
            eprintln!("trilands: niri non risponde: {e}");
        }
    }

    fn indice(&self, s: &wl_surface::WlSurface) -> Option<usize> {
        self.barre.iter().position(|b| b.layer.wl_surface() == s)
    }

    fn rotella(&mut self, i: usize, passi: f64) {
        self.scorrimento += passi;
        let scatti = self.scorrimento.trunc();
        if scatti == 0.0 {
            return;
        }
        self.scorrimento -= scatti;
        let giu = scatti > 0.0;
        match self.barre[i].puntatore.and_then(|p| zona(&self.barre[i].zone, p)) {
            Some(Azione::Volume) => self.chiedi_volume(ComandoVolume::Cambia(-5 * scatti as i32)),
            Some(Azione::Workspace(_)) if giu => self.esegui(Action::FocusWorkspaceDown {}),
            Some(Azione::Workspace(_)) => self.esegui(Action::FocusWorkspaceUp {}),
            Some(Azione::App(k)) => {
                if let Some(b) = &self.bus {
                    b.scorri(&k, -120 * scatti as i32);
                }
            }
            Some(Azione::Isle | Azione::Rapide) | None => {}
        }
    }
}

/// Un numero da 0 a 1: per le barrette non serve una libreria.
fn caso() -> f64 {
    use std::hash::{BuildHasher, RandomState};
    (RandomState::new().hash_one(0u8) >> 11) as f64 / (1u64 << 53) as f64
}

fn zona(zone: &[(Rett, Azione)], p: (f64, f64)) -> Option<Azione> {
    zone.iter().find(|(r, _)| r.contiene(p)).map(|(_, a)| a.clone())
}

// ── Il pannello: Isle e i menù delle app ─────────────────────────────────────
impl App {
    fn menu_aperto(&self) -> Option<&str> {
        match self.pannello.as_ref().filter(|p| !p.chiude).map(|p| &p.contenuto) {
            Some(Contenuto::Menu(m)) => Some(&m.chiave),
            _ => None,
        }
    }

    fn isle_aperta(&self) -> bool {
        self.pannello.as_ref().is_some_and(|p| !p.chiude && matches!(p.contenuto, Contenuto::Isle(_)))
    }

    /// `ancora`: il centro del pannello, in coordinate della barra. `larga`: da
    /// che larghezza parte.
    fn apri(&mut self, contenuto: Contenuto, uscita: &wl_output::WlOutput, ancora: f64, larga: f64, fisso: bool) {
        // niente può coprire la richiesta di una password
        let password = matches!(contenuto, Contenuto::Password(_));
        if !password && self.password_aperta().is_some() {
            return;
        }
        self.chiudi();
        let Some(b) = self.barre.iter().find(|b| b.uscita == *uscita) else { return };
        let info = self.uscite.info(uscita).and_then(|i| i.logical_size);
        let schermo = info.map_or((f64::from(b.larghezza), 720.0), |(w, h)| (f64::from(w), f64::from(h)));
        let m = self.stile.margine.round();
        let scala = b.scala;
        let sotto = m + self.stile.altezza.ceil() + STACCO;
        let massima = (schermo.1 - sotto - m).max(80.0);
        let mut misura = contenuto.misura(&self.stile, &self.dati());
        misura.1 = misura.1.min(massima);
        let isle = matches!(contenuto, Contenuto::Isle(_));
        // spazio per il rimbalzo della molla
        let agio = if isle { 24.0 } else { 0.0 };
        let superficie = (misura.0 + agio, (misura.1 + agio / 2.0).min(massima));
        // la password sta al centro, un po' in alto
        let (sotto, ancora) = if password {
            (((schermo.1 - misura.1) * 0.4).max(0.0).round(), schermo.0 / 2.0 - m)
        } else {
            (sotto, ancora)
        };
        let x = (m + ancora - superficie.0 / 2.0).round();
        let x = x.min(schermo.0 - m - superficie.0).max(m);

        self.pannello = None;
        self.chiudi_isle = None;
        self.apri_isle = None;
        let ws = self.compositore.create_surface(&self.qh);
        let sfocatura =
            self.gestore_sfocatura.as_ref().map(|g| g.get_background_effect(&ws, &self.qh, SenzaEventi));
        let nome = match contenuto {
            Contenuto::Isle(_) => "trilands-isle",
            Contenuto::Menu(_) => "trilands-menu",
            Contenuto::Rapide(_) => "trilands-rapide",
            Contenuto::Password(_) => "trilands-password",
        };
        let layer =
            self.layer_shell.create_layer_surface(&self.qh, ws, Layer::Overlay, Some(nome), Some(uscita));
        layer.set_anchor(Anchor::TOP | Anchor::LEFT);
        layer.set_size(superficie.0 as u32, superficie.1 as u32);
        layer.set_margin(sotto as i32, 0, 0, x as i32);
        layer.set_exclusive_zone(-1);
        layer.commit();

        let mut p = Pannello {
            larga: Molla::nuova(if isle { larga.min(misura.0) } else { misura.0 }, isle),
            alta: Molla::nuova(0.0, isle),
            contenuto,
            uscita: uscita.clone(),
            layer,
            sfocatura,
            superficie,
            misura,
            massima,
            scala,
            configurato: false,
            chiude: false,
            fisso: false,
            teli: Vec::new(),
            zone: Vec::new(),
            puntatore: None,
            trascina: None,
            scorri: 0.0,
            scorri_max: 0.0,
            in_volo: false,
            sporco: false,
            ultimo: Instant::now(),
        };
        (p.larga.meta, p.alta.meta) = misura;
        self.pannello = Some(p);
        if fisso {
            self.fissa();
        } else if let Some(p) = &self.pannello {
            p.layer.set_keyboard_interactivity(KeyboardInteractivity::OnDemand);
            p.layer.commit();
        }
    }

    /// Prende la tastiera e resta aperto finché non si clicca fuori.
    fn fissa(&mut self) {
        let Some(p) = self.pannello.as_mut().filter(|p| !p.fisso) else { return };
        p.fisso = true;
        self.chiudi_isle = None;
        p.layer.set_keyboard_interactivity(KeyboardInteractivity::Exclusive);
        p.layer.commit();
        let Some(v) = &self.viewporter else { return };
        for b in &self.barre {
            let ws = self.compositore.create_surface(&self.qh);
            let vista = v.get_viewport(&ws, &self.qh, SenzaEventi);
            let layer = self.layer_shell.create_layer_surface(
                &self.qh,
                ws,
                Layer::Top,
                Some("trilands-telo"),
                Some(&b.uscita),
            );
            layer.set_anchor(Anchor::TOP | Anchor::BOTTOM | Anchor::LEFT | Anchor::RIGHT);
            layer.set_exclusive_zone(-1);
            layer.commit();
            p.teli.push(Telo { layer, vista });
        }
    }

    fn chiudi(&mut self) {
        self.menu_atteso = None;
        self.apri_isle = None;
        let Some(p) = self.pannello.as_mut().filter(|p| !p.chiude) else { return };
        p.chiude = true;
        p.fisso = false;
        p.teli.clear();
        p.zone.clear();
        p.puntatore = None;
        p.trascina = None;
        p.layer.set_keyboard_interactivity(KeyboardInteractivity::None);
        p.alta.meta = 0.0;
        match &mut p.contenuto {
            Contenuto::Rapide(a) => a.password = None,
            // chi aspetta riceve "annullata", se non ha già avuto un sì
            Contenuto::Password(a) => a.termina(),
            Contenuto::Menu(m) => {
                if let Some(b) = &self.bus {
                    b.evento_menu(&m.chiave, 0, "closed");
                }
            }
            Contenuto::Isle(i) => {
                self.ultima_pagina = i.pagina;
                let pillola = self.barre.iter().find(|b| b.uscita == p.uscita).map(|b| b.pillola.w);
                p.larga.meta = pillola.unwrap_or(p.larga.ora);
            }
        }
        if !p.configurato {
            self.pannello = None;
        }
        self.osserva_musica();
        self.ridisegna_pannello();
    }

    /// `isled` legge la posizione ogni secondo solo mentre la si guarda.
    fn osserva_musica(&self) {
        let guarda = self.isle_aperta()
            && matches!(&self.pannello, Some(p) if matches!(&p.contenuto, Contenuto::Isle(i) if i.pagina == Pagina::Musica));
        self.comanda(isle::MUSICA, "SetWatching", guarda);
    }

    fn apri_isle(&mut self, uscita: &wl_output::WlOutput, fisso: bool) {
        let Some(b) = self.barre.iter().find(|b| b.uscita == *uscita) else { return };
        let (centro, larga) = (b.pillola.x + b.pillola.w / 2.0, b.pillola.w);
        // la pagina di ciò che è in corso, altrimenti l'ultima vista
        let pagina = match (self.isle.musica_viva(), self.isle.timer_vivo()) {
            (true, _) => Pagina::Musica,
            (_, true) => Pagina::Timer,
            _ => self.ultima_pagina,
        };
        let c = IsleAperta { pagina, testo: String::new(), giorno: isle::oggi(), lingua: self.lingua };
        self.apri(Contenuto::Isle(c), uscita, centro, larga, fisso);
        self.osserva_musica();
    }

    fn clic_isle(&mut self, i: usize) {
        let uscita = self.barre[i].uscita.clone();
        match &self.pannello {
            Some(p) if self.isle_aperta() && p.uscita == uscita => {
                if p.fisso { self.chiudi() } else { self.fissa() }
            }
            _ => self.apri_isle(&uscita, true),
        }
    }

    fn scorciatoia_isle(&mut self) {
        if !self.stile.isle {
            return;
        }
        if self.isle_aperta() {
            self.chiudi();
        } else {
            if let Some(u) = self.uscita_attiva() {
                self.apri_isle(&u, true);
            }
        }
        self.aggiorna();
        self.riarma();
    }

    /// Aperta al passaggio, Isle segue il puntatore: dentro la pillola o il
    /// pannello resta, fuori si richiude.
    fn passaggio_isle(&mut self) {
        let sulla = self.barre.iter().find(|b| {
            b.puntatore.and_then(|p| zona(&b.zone, p)) == Some(Azione::Isle)
        });
        let sulla = sulla.map(|b| b.uscita.clone());
        if self.isle_aperta() {
            let Some(p) = self.pannello.as_mut() else { return };
            let scrive = p.contenuto.scrive().is_some_and(|t| !t.is_empty());
            if p.fisso || scrive || p.puntatore.is_some() || sulla.is_some() {
                self.chiudi_isle = None;
            } else {
                self.chiudi_isle.get_or_insert(Instant::now() + USCITA);
            }
            return;
        }
        let libero = self.pannello.as_ref().is_none_or(|p| p.chiude) && self.menu_atteso.is_none();
        match sulla.filter(|_| self.stile.isle_al_passaggio && libero) {
            None => self.apri_isle = None,
            Some(u) if self.apri_isle.as_ref().is_some_and(|(_, a)| *a == u) => {}
            Some(u) => {
                let tra = Duration::from_millis(self.stile.isle_ritardo as u64);
                self.apri_isle = Some((Instant::now() + tra, u));
            }
        }
    }

    fn clic_app(&mut self, i: usize, chiave: String, tasto: u32) {
        let Some(bus) = &self.bus else { return };
        let b = &self.barre[i];
        let cerca = |(_, a): &&(Rett, Azione)| *a == Azione::App(chiave.clone());
        let Some((z, _)) = b.zone.iter().find(cerca) else { return };
        let centro = z.x + z.w / 2.0;
        let posto = self.uscite.info(&b.uscita).and_then(|i| i.logical_position).unwrap_or((0, 0));
        let (x, y) = (posto.0 + centro as i32, posto.1 + self.stile.altezza as i32);
        self.menu_atteso = Some((chiave.clone(), b.uscita.clone(), centro));
        match tasto {
            TASTO_SINISTRO => bus.attiva(chiave, x, y),
            TASTO_CENTRALE => bus.secondaria(&chiave, x, y),
            TASTO_DESTRO => bus.apri_menu(chiave, x, y),
            _ => {}
        }
    }

    fn arriva_menu(&mut self, chiave: String, voci: Vec<VoceMenu>, nuovo: bool) {
        if nuovo {
            // nel frattempo si è cliccato altrove: il menù non serve più
            let Some((k, uscita, centro)) = self.menu_atteso.take_if(|m| m.0 == chiave) else { return };
            let c = Contenuto::Menu(MenuAperto { chiave: k, voci, espansi: Default::default() });
            return self.apri(c, &uscita, centro, 0.0, true);
        }
        if self.menu_aperto() != Some(chiave.as_str()) {
            return;
        }
        if let Some(p) = &mut self.pannello
            && let Contenuto::Menu(m) = &mut p.contenuto
        {
            m.voci = voci;
        }
        self.rimisura();
    }

    /// Il contenuto è cambiato: la superficie prende la misura nuova.
    fn rimisura(&mut self) {
        let Some(p) = self.pannello.as_ref().filter(|p| !p.chiude) else { return };
        let (_, h) = p.contenuto.misura(&self.stile, &self.dati());
        let Some(p) = &mut self.pannello else { return };
        let h = h.min(p.massima);
        p.misura.1 = h;
        p.alta.meta = h;
        if h > p.superficie.1 {
            p.superficie.1 = h;
            p.layer.set_size(p.superficie.0 as u32, h as u32);
            p.layer.commit();
        }
        p.sporco = true;
    }

    fn configura_pannello(&mut self, layer: &LayerSurface, misura: (u32, u32)) {
        let Some(p) = &mut self.pannello else { return };
        let s = layer.wl_surface();
        if p.layer.wl_surface() == s {
            if !p.configurato {
                p.configurato = true;
                p.ultimo = Instant::now();
            }
            // il fotogramma in volo ha ancora la misura vecchia
            p.in_volo = false;
            p.sporco = true;
            self.ridisegna_pannello();
        } else if let Some(t) = p.teli.iter().find(|t| t.layer.wl_surface() == s) {
            // un solo pixel trasparente, steso su tutto lo schermo
            let Ok((buffer, tela)) = self.pool.create_buffer(1, 1, 4, wl_shm::Format::Argb8888) else { return };
            // dietro una password lo schermo si scurisce
            let buio = matches!(p.contenuto, Contenuto::Password(_));
            tela[..4].copy_from_slice(&[0, 0, 0, if buio { 120 } else { 0 }]);
            t.vista.set_destination(misura.0.max(1) as i32, misura.1.max(1) as i32);
            if buffer.attach_to(s).is_ok() {
                t.layer.commit();
            }
        }
    }

    fn fotogramma(&mut self, s: &wl_surface::WlSurface) {
        let Some(p) = self.pannello.as_mut().filter(|p| p.layer.wl_surface() == s) else { return };
        p.in_volo = false;
        if p.anima() || p.sporco {
            self.ridisegna_pannello();
        }
    }

    fn ridisegna_pannello(&mut self) {
        let Some(p) = &mut self.pannello else { return };
        if !p.configurato || p.in_volo {
            p.sporco = true;
            return;
        }
        let adesso = Instant::now();
        // dopo una pausa la molla riparte da ferma, non recupera il tempo
        let dt = (adesso - p.ultimo).as_secs_f64().min(0.05);
        p.ultimo = adesso;
        p.larga.avanza(dt);
        p.alta.avanza(dt);
        if p.chiude && p.alta.ora < 2.0 {
            self.pannello = None;
            return;
        }
        if let Err(e) = self.dipingi_pannello() {
            eprintln!("trilands: pannello non disegnato: {e}");
            self.pannello = None;
        }
    }

    fn dipingi_pannello(&mut self) -> Result<(), Errore> {
        let Some(p) = &mut self.pannello else { return Ok(()) };
        let d = Dati { isle: &self.isle, rapide: &self.rapide, volume: self.volume, batteria: self.batteria };
        let k = p.scala;
        let (w, h) = (p.superficie.0 as i32 * k, p.superficie.1 as i32 * k);
        let mut immagine = cairo::ImageSurface::create(cairo::Format::ARgb32, w, h)?;
        let forma = p.sagoma();
        let sopra = p.gesto();
        let esito = {
            let cr = cairo::Context::new(&immagine)?;
            cr.scale(f64::from(k), f64::from(k));
            let q = pagine::Quadro {
                forma,
                misura: p.misura,
                alfa: p.alfa(),
                scorri: p.scorri,
                sopra: sopra.as_ref(),
            };
            pagine::disegna(&cr, &q, &p.contenuto, &d, &self.stile)?
        };
        p.sporco = false;
        if !p.chiude {
            p.scorri_max = esito.scorri_max;
            p.scorri = p.scorri.clamp(0.0, esito.scorri_max);
            p.zone = esito.zone;
            // sotto un puntatore fermo ora c'è altro
            p.sporco = p.gesto() != sopra;
        }
        let passo = immagine.stride();
        let (buffer, tela) = self.pool.create_buffer(w, h, passo, wl_shm::Format::Argb8888)?;
        let dati = immagine.data()?;
        tela[..dati.len()].copy_from_slice(&dati);

        let s = p.layer.wl_surface();
        let regione = Region::new(&self.compositore)?;
        let raggio = p.contenuto.raggio().min(forma.h / 2.0).min(forma.w / 2.0);
        for (x, y, w, h) in disegno::regione(forma, [raggio; 4]) {
            regione.add(x, y, w, h);
        }
        s.set_input_region(Some(regione.wl_region()));
        if let Some(b) = &p.sfocatura {
            b.set_blur_region(Some(regione.wl_region()));
        }
        s.set_buffer_scale(k);
        s.damage_buffer(0, 0, w, h);
        if p.anima() || p.sporco || p.chiude {
            s.frame(&self.qh, FrameCallbackData(s.clone()));
            p.in_volo = true;
        }
        buffer.attach_to(s)?;
        p.layer.commit();
        Ok(())
    }

    fn puntatore_pannello(&mut self, e: &PointerEvent) {
        let Some(p) = self.pannello.as_mut().filter(|p| !p.chiude) else { return };
        if p.layer.wl_surface() != &e.surface {
            let telo = p.teli.iter().any(|t| t.layer.wl_surface() == &e.surface);
            match e.kind {
                PointerEventKind::Enter { serial } => self.freccia(serial),
                PointerEventKind::Press { .. } if telo && !matches!(p.contenuto, Contenuto::Password(_)) => self.chiudi(),
                _ => {}
            }
            return;
        }
        match e.kind {
            PointerEventKind::Enter { serial } => {
                p.puntatore = Some(e.position);
                self.freccia(serial);
            }
            PointerEventKind::Motion { .. } => {
                p.puntatore = Some(e.position);
                if let Some(g) = p.trascina.clone() {
                    self.gesto(g, e.position);
                }
            }
            PointerEventKind::Leave { .. } => p.puntatore = None,
            PointerEventKind::Release { button: TASTO_SINISTRO, .. } => {
                if p.trascina.take().is_some() {
                    self.chiedi_volume(ComandoVolume::Leggi);
                }
            }
            PointerEventKind::Press { button: TASTO_SINISTRO, .. } => {
                p.puntatore = Some(e.position);
                if let Some(g) = p.gesto() {
                    if matches!(g, Gesto::Cursore(_)) {
                        p.trascina = Some(g.clone());
                    }
                    self.gesto(g, e.position);
                }
            }
            PointerEventKind::Axis { vertical, .. } => {
                let passi = if vertical.value120 != 0 {
                    f64::from(vertical.value120) / 120.0
                } else {
                    vertical.absolute / 28.0
                };
                match p.gesto() {
                    // sulle linguette la rotella cambia pagina, sui minuti li cambia
                    Some(g @ (Gesto::Pagina(_) | Gesto::Minuti(..) | Gesto::Cursore(_))) => {
                        self.scorrimento += passi;
                        let scatti = self.scorrimento.trunc();
                        self.scorrimento -= scatti;
                        match g {
                            _ if scatti == 0.0 => {}
                            Gesto::Minuti(k, _) => self.gesto(Gesto::Minuti(k, -scatti as i64), e.position),
                            Gesto::Cursore(c) => self.sposta(c, |k| k - 0.05 * scatti),
                            _ => self.sfoglia(scatti as i32),
                        }
                    }
                    _ => p.scorri = (p.scorri + passi * 28.0).clamp(0.0, p.scorri_max),
                }
            }
            _ => {}
        }
    }

    fn freccia(&self, serial: u32) {
        if let Some((_, Some(forma))) = &self.puntatore {
            forma.set_shape(serial, Shape::Default);
        }
    }

    fn sfoglia(&mut self, passi: i32) {
        if let Some(p) = &mut self.pannello
            && let Contenuto::Isle(i) = &mut p.contenuto
        {
            i.pagina = i.pagina.accanto(passi);
            i.testo.clear();
            p.scorri = 0.0;
        }
        self.osserva_musica();
    }

    fn gesto(&mut self, g: Gesto, (x, _): (f64, f64)) {
        let Some(p) = self.pannello.as_mut().filter(|p| !p.chiude) else { return };
        match (g, &mut p.contenuto) {
            (Gesto::Cursore(c), _) => {
                let zona = p.zone.iter().find(|(_, g)| *g == Gesto::Cursore(c)).map(|(z, _)| *z);
                if let Some(z) = zona {
                    self.sposta(c, |_| (x - z.x) / z.w);
                }
            }
            (g, Contenuto::Rapide(_)) => self.gesto_rapide(g),
            (g, Contenuto::Password(a)) => match g {
                Gesto::Conferma => a.conferma(),
                Gesto::Annulla => {
                    self.chiudi();
                    self.prossima_password();
                }
                Gesto::Utente => {
                    a.utente = (a.utente + 1) % a.richiesta.utenti.len();
                    (a.avviso, a.errore) = (String::new(), false);
                    self.conversa();
                }
                _ => {}
            },
            (Gesto::Voce(id), Contenuto::Menu(m)) => {
                if let Some(b) = &self.bus {
                    b.evento_menu(&m.chiave, id, "clicked");
                }
                self.chiudi();
            }
            (Gesto::Sottomenu(id), Contenuto::Menu(m)) => {
                let apre = m.espansi.insert(id);
                if !apre {
                    m.espansi.remove(&id);
                }
                if let Some(b) = self.bus.as_ref().filter(|_| apre) {
                    b.rileggi_menu(m.chiave.clone(), id);
                }
                self.rimisura();
            }
            (Gesto::Pagina(pg), Contenuto::Isle(i)) => {
                i.pagina = pg;
                i.testo.clear();
                p.scorri = 0.0;
                self.osserva_musica();
            }
            (Gesto::Giorno(g), Contenuto::Isle(i)) => {
                i.giorno = g;
                p.scorri = 0.0;
            }
            (Gesto::Mese(d), Contenuto::Isle(i)) => {
                i.giorno = altro_mese(i.giorno, d);
                p.scorri = 0.0;
            }
            (Gesto::Cerca, _) => {
                let zona = p.zone.iter().find(|(_, g)| *g == Gesto::Cerca).map(|(z, _)| *z);
                if let Some(z) = zona {
                    let k = ((x - z.x) / z.w).clamp(0.0, 1.0);
                    self.comanda(isle::MUSICA, "SetPosition", (k * self.isle.musica.length_us as f64) as i64);
                }
            }
            (Gesto::Musica(m), _) => self.comanda(isle::MUSICA, m, ()),
            (Gesto::Timer(m), _) => self.comanda(isle::TIMER, m, ()),
            (Gesto::Minuti(chiave, d), _) => {
                let massimo = if chiave == "focus_minutes" { 180 } else { 60 };
                let n = (self.isle.minuti(chiave) + d).clamp(1, massimo);
                if let Some(c) = self.isle.config.as_object_mut() {
                    c.insert(chiave.to_owned(), n.into());
                    self.comanda(isle::TIMER, "SetConfig", self.isle.config.to_string());
                }
            }
            (Gesto::Completa(id, si), _) => self.comanda(isle::COMPITI, "SetDone", (id, si)),
            (Gesto::TogliCompito(id), _) => self.comanda(isle::COMPITI, "Remove", id),
            (Gesto::TogliEvento(id), _) => self.comanda(isle::CALENDARIO, "Remove", id),
            _ => {}
        }
    }

    fn tasto(&mut self, e: &KeyEvent) {
        let Some(p) = self.pannello.as_mut().filter(|p| !p.chiude) else { return };
        match e.keysym {
            Keysym::Escape => match &mut p.contenuto {
                Contenuto::Rapide(a) if a.sezione != Sezione::Casa => self.gesto_rapide(Gesto::Annulla),
                Contenuto::Password(_) => self.gesto(Gesto::Annulla, (0.0, 0.0)),
                _ => self.chiudi(),
            },
            k if p.contenuto.segreto().is_some() => {
                let Some(s) = p.contenuto.segreto() else { return };
                match k {
                    Keysym::Return | Keysym::KP_Enter => self.gesto(Gesto::Conferma, (0.0, 0.0)),
                    Keysym::BackSpace if self.ctrl => s.svuota(),
                    Keysym::BackSpace => s.togli(),
                    _ if self.ctrl => {}
                    _ => s.aggiungi(e.utf8.as_deref().unwrap_or_default()),
                }
            }
            Keysym::Tab => self.sfoglia(1),
            Keysym::ISO_Left_Tab => self.sfoglia(-1),
            Keysym::Return | Keysym::KP_Enter => {
                if let Contenuto::Isle(i) = &mut p.contenuto {
                    let testo = std::mem::take(&mut i.testo).trim().to_owned();
                    let giorno = i.giorno.format("%Y-%m-%d").to_string();
                    match i.pagina {
                        _ if testo.is_empty() => {}
                        Pagina::Promemoria => self.comanda(isle::COMPITI, "Add", testo),
                        Pagina::Calendario => self.comanda(isle::CALENDARIO, "Add", (giorno, testo)),
                        _ => {}
                    }
                }
            }
            k => {
                if let Some(t) = p.contenuto.scrive() {
                    match k {
                        Keysym::BackSpace if self.ctrl => {
                            let fine = t.trim_end().rfind(' ').map_or(0, |i| i + 1);
                            t.truncate(fine);
                        }
                        Keysym::BackSpace => {
                            t.pop();
                        }
                        _ if self.ctrl => {}
                        _ => {
                            if let Some(s) = e.utf8.as_deref().filter(|_| t.len() < 400) {
                                t.extend(s.chars().filter(|c| !c.is_control()));
                            }
                        }
                    }
                }
            }
        }
        self.aggiorna();
        self.riarma();
    }
}

// ── Impostazioni rapide e password di sistema ───────────────────────────────
impl App {
    fn dati(&self) -> Dati<'_> {
        Dati { isle: &self.isle, rapide: &self.rapide, volume: self.volume, batteria: self.batteria }
    }

    fn rapide_aperte(&self) -> Option<&RapideAperte> {
        match self.pannello.as_ref().filter(|p| !p.chiude).map(|p| &p.contenuto) {
            Some(Contenuto::Rapide(a)) => Some(a),
            _ => None,
        }
    }

    fn password_aperta(&self) -> Option<&Accesso> {
        match self.pannello.as_ref().filter(|p| !p.chiude).map(|p| &p.contenuto) {
            Some(Contenuto::Password(a)) => Some(a),
            _ => None,
        }
    }

    fn trascina(&self, c: Cursore) -> bool {
        self.pannello.as_ref().is_some_and(|p| p.trascina == Some(Gesto::Cursore(c)))
    }

    fn rapida(&self, c: Comando) {
        let _ = self.comandi_rapide.send(c);
    }

    fn uscita_attiva(&self) -> Option<wl_output::WlOutput> {
        let attivo = self.niri.workspaces.workspaces.values().find(|w| w.is_focused);
        let nome = attivo.and_then(|w| w.output.clone());
        self.barre.iter().find(|b| b.nome == nome).or(self.barre.first()).map(|b| b.uscita.clone())
    }

    fn apri_rapide(&mut self, uscita: &wl_output::WlOutput) {
        self.rapida(Comando::Leggi);
        // l'ancora oltre il bordo: il pannello si allinea a destra
        self.apri(Contenuto::Rapide(RapideAperte::default()), uscita, f64::from(u16::MAX), 0.0, true);
    }

    fn scorciatoia_rapide(&mut self) {
        if self.rapide_aperte().is_some() {
            self.chiudi();
        } else if let Some(u) = self.uscita_attiva() {
            self.apri_rapide(&u);
        }
        self.aggiorna();
        self.riarma();
    }

    /// Sposta un cursore: `f` riceve e restituisce un valore da 0 a 1.
    fn sposta(&mut self, c: Cursore, f: impl FnOnce(f64) -> f64) {
        match c {
            Cursore::Volume => {
                let Some(v) = &mut self.volume else { return };
                let n = (f(f64::from(v.percento) / 100.0).clamp(0.0, 1.0) * 100.0).round() as u32;
                if n != v.percento {
                    *v = Volume { percento: n, muto: v.muto && n == 0 };
                    self.chiedi_volume(ComandoVolume::Metti(n));
                }
            }
            Cursore::Luminosita => {
                let Some(v) = self.rapide.luminosita else { return };
                let n = f(v).clamp(0.01, 1.0);
                if (n - v).abs() > 0.004 {
                    self.rapide.luminosita = Some(n);
                    self.rapida(Comando::Luminosita(n));
                }
            }
        }
        if let Some(p) = &mut self.pannello {
            p.sporco = true;
        }
    }

    fn gesto_rapide(&mut self, g: Gesto) {
        let Some(p) = self.pannello.as_mut().filter(|p| !p.chiude) else { return };
        let Contenuto::Rapide(a) = &mut p.contenuto else { return };
        if !matches!(g, Gesto::Potere(_)) {
            a.conferma = None;
        }
        a.errore.clear();
        let mut fai = None;
        match g {
            Gesto::Sezione(s) => {
                a.sezione = s;
                a.password = None;
                p.scorri = 0.0;
                fai = (s == Sezione::Wifi).then_some(Comando::CercaReti);
            }
            Gesto::Annulla if a.password.is_some() => a.password = None,
            Gesto::Annulla => {
                a.sezione = Sezione::Casa;
                p.scorri = 0.0;
            }
            Gesto::Muto => self.chiedi_volume(ComandoVolume::Muto),
            Gesto::Tasto(t) => fai = tasto_rapido(t, &mut self.rapide),
            Gesto::Rete(nome) => {
                let reti = self.rapide.wifi.iter().flat_map(|w| &w.reti);
                let Some(r) = reti.into_iter().find(|r| r.nome == nome).cloned() else { return };
                if a.attesa.is_some() {
                    // una alla volta
                } else if r.attiva {
                    fai = Some(Comando::Scollega);
                } else if r.salvata || !r.protetta {
                    a.attesa = Some(nome);
                    fai = Some(Comando::Connetti(Box::new(r), None));
                } else if r.aziendale {
                    a.errore = "Rete aziendale: configurala con nmtui".into();
                } else {
                    a.password = Some((r, Segreto::default()));
                }
            }
            Gesto::Conferma => {
                if let Some((r, s)) = a.password.take_if(|(_, s)| s.testo().len() >= 8) {
                    a.attesa = Some(r.nome.clone());
                    fai = Some(Comando::Connetti(Box::new(r), Some(s)));
                }
            }
            Gesto::Dispositivo(nome) => {
                let tutti = self.rapide.bluetooth.iter().flat_map(|b| &b.dispositivi);
                let d = tutti.into_iter().find(|d| d.nome == nome).cloned();
                if a.attesa.is_none() && d.is_some() {
                    a.attesa = Some(nome);
                    fai = d.map(Comando::Dispositivo);
                }
            }
            Gesto::Uscita(id) => fai = Some(Comando::Uscita(id)),
            Gesto::Potere(q) => {
                if matches!(q, Potere::Riavvia | Potere::Spegni) && a.conferma != Some(q) {
                    a.conferma = Some(q);
                } else {
                    self.chiudi();
                    match q {
                        Potere::Blocca => fai = Some(Comando::Blocca),
                        Potere::Sospendi => fai = Some(Comando::Sospendi),
                        Potere::Riavvia => fai = Some(Comando::Riavvia),
                        Potere::Spegni => fai = Some(Comando::Spegni),
                        // niri chiede conferma da sé
                        Potere::Esci => self.esegui(Action::Quit { skip_confirmation: false }),
                    }
                }
            }
            _ => {}
        }
        if let Some(c) = fai {
            self.rapida(c);
        }
        self.rimisura();
    }

    fn rapide_fatto(&mut self, f: rapide::Fine) {
        let aperte = match self.pannello.as_mut().filter(|p| !p.chiude).map(|p| &mut p.contenuto) {
            Some(Contenuto::Rapide(a)) => Some(a),
            _ => None,
        };
        match (aperte, f.errore) {
            (Some(a), errore) => {
                a.attesa = None;
                a.errore = errore.unwrap_or_default();
                if let Some(r) = f.password.filter(|_| a.sezione == Sezione::Wifi && a.password.is_none()) {
                    a.password = Some((*r, Segreto::default()));
                }
                self.rimisura();
            }
            (None, Some(e)) => {
                if let Some(b) = &self.bus {
                    b.notifica("Impostazioni rapide", &e);
                }
            }
            _ => {}
        }
    }

    fn polkit(&mut self, n: polkit::Notizia) {
        match n {
            polkit::Notizia::Nuova(r) => {
                self.richieste.push_back(r);
                self.prossima_password();
            }
            polkit::Notizia::Annullata(c) => {
                self.richieste.retain(|r| r.cookie != c);
                if self.password_aperta().is_some_and(|a| a.richiesta.cookie == c) {
                    self.chiudi();
                    self.prossima_password();
                }
            }
            polkit::Notizia::Pam(numero, e) => {
                let Some(Contenuto::Password(a)) = self.pannello.as_mut().map(|p| &mut p.contenuto) else { return };
                // le righe di una conversazione già chiusa non contano
                if a.conversazione.as_ref().is_none_or(|c| c.numero != numero) {
                    return;
                }
                match a.pam(e) {
                    Esito::Continua => {}
                    Esito::Riprova => self.conversa(),
                    Esito::Concluso(si) => {
                        if si {
                            let _ = a.richiesta.fine.try_send(true);
                        }
                        self.chiudi();
                        self.prossima_password();
                    }
                }
            }
        }
        if let Some(p) = &mut self.pannello {
            p.sporco = true;
        }
    }

    /// Comincia un tentativo con l'utente scelto.
    fn conversa(&mut self) {
        self.conversazioni += 1;
        if let Some(Contenuto::Password(a)) = self.pannello.as_mut().map(|p| &mut p.contenuto) {
            a.avvia(self.conversazioni, self.tx.clone());
        }
    }

    /// Senza schermi la richiesta cade, e per chi aspetta è annullata.
    fn prossima_password(&mut self) {
        while self.password_aperta().is_none() {
            let Some(r) = self.richieste.pop_front() else { return };
            let Some(u) = self.uscita_attiva() else { continue };
            self.apri(Contenuto::Password(Box::new(Accesso::nuovo(r))), &u, 0.0, 0.0, true);
            self.conversa();
        }
    }
}

/// L'effetto si vede subito; la lettura dopo il comando dice com'è davvero.
fn tasto_rapido(t: Tasto, r: &mut Rapide) -> Option<Comando> {
    let inverti = |v: &mut bool| {
        *v = !*v;
        *v
    };
    Some(match t {
        Tasto::Wifi => Comando::AccendiWifi(inverti(&mut r.wifi.as_mut()?.acceso)),
        Tasto::Bluetooth => Comando::AccendiBluetooth(inverti(&mut r.bluetooth.as_mut()?.acceso)),
        Tasto::Silenzio => Comando::Silenzio(inverti(r.silenzio.as_mut()?)),
        Tasto::Notte => Comando::Notte(inverti(r.notte.as_mut()?)),
        Tasto::Microfono => {
            inverti(r.microfono_muto.as_mut()?);
            Comando::Microfono
        }
        Tasto::Profilo => {
            let (ora, tutti) = r.profilo.as_mut()?;
            let i = tutti.iter().position(|p| p == ora).map_or(0, |i| i + 1);
            *ora = tutti.get(i).or(tutti.first())?.clone();
            Comando::Profilo(ora.clone())
        }
    })
}

fn altro_mese(g: NaiveDate, d: i32) -> NaiveDate {
    let m = Months::new(d.unsigned_abs());
    let nuovo = if d < 0 { g.checked_sub_months(m) } else { g.checked_add_months(m) };
    // tornando al mese in corso si riparte da oggi
    let oggi = isle::oggi();
    match nuovo {
        Some(n) if (n.year(), n.month()) == (oggi.year(), oggi.month()) => oggi,
        Some(n) => n.with_day(1).unwrap_or(n),
        None => g,
    }
}

impl OutputHandler for App {
    fn output_state(&mut self) -> &mut OutputState {
        &mut self.uscite
    }

    fn new_output(&mut self, _: &Connection, qh: &QueueHandle<Self>, uscita: wl_output::WlOutput) {
        let superficie = self.compositore.create_surface(qh);
        let sfocatura = self
            .gestore_sfocatura
            .as_ref()
            .map(|g| g.get_background_effect(&superficie, qh, SenzaEventi));
        let layer = self.layer_shell.create_layer_surface(
            qh,
            superficie,
            Layer::Top,
            Some("trilands"),
            Some(&uscita),
        );
        let altezza = self.stile.altezza.ceil() as u32;
        let m = self.stile.margine.round() as i32;
        layer.set_anchor(Anchor::TOP | Anchor::LEFT | Anchor::RIGHT);
        layer.set_size(0, altezza);
        layer.set_margin(m, m, 0, m);
        layer.set_exclusive_zone(altezza as i32);
        layer.set_keyboard_interactivity(KeyboardInteractivity::None);
        layer.commit();
        let info = self.uscite.info(&uscita);
        self.barre.push(Barra {
            nome: info.as_ref().and_then(|i| i.name.clone()),
            scala: info.map_or(1, |i| i.scale_factor.max(1)),
            uscita,
            layer,
            sfocatura,
            larghezza: 0,
            pillola: Rett { x: 0.0, y: 0.0, w: 0.0, h: 0.0 },
            zone: Vec::new(),
            puntatore: None,
            vista: None,
        });
    }

    fn update_output(&mut self, _: &Connection, _: &QueueHandle<Self>, uscita: wl_output::WlOutput) {
        let nome = self.uscite.info(&uscita).and_then(|i| i.name);
        if let Some(b) = self.barre.iter_mut().find(|b| b.uscita == uscita) {
            b.nome = nome;
        }
        self.aggiorna();
    }

    fn output_destroyed(&mut self, _: &Connection, _: &QueueHandle<Self>, uscita: wl_output::WlOutput) {
        self.barre.retain(|b| b.uscita != uscita);
        if self.pannello.as_ref().is_some_and(|p| p.uscita == uscita) {
            self.pannello = None;
            self.prossima_password();
        }
    }
}

impl Drop for Barra {
    fn drop(&mut self) {
        if let Some(s) = self.sfocatura.take() {
            s.destroy();
        }
    }
}

impl LayerShellHandler for App {
    fn closed(&mut self, _: &Connection, _: &QueueHandle<Self>, layer: &LayerSurface) {
        let s = layer.wl_surface();
        self.barre.retain(|b| b.layer.wl_surface() != s);
        if self.pannello.as_ref().is_some_and(|p| p.layer.wl_surface() == s) {
            self.pannello = None;
        }
    }

    fn configure(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        layer: &LayerSurface,
        c: LayerSurfaceConfigure,
        _: u32,
    ) {
        self.configura_pannello(layer, c.new_size);
        if let Some(i) = self.indice(layer.wl_surface()) {
            self.barre[i].larghezza = c.new_size.0;
            self.barre[i].vista = None;
            self.aggiorna();
        }
    }
}

impl CompositorHandler for App {
    fn scale_factor_changed(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        s: &wl_surface::WlSurface,
        scala: i32,
    ) {
        if let Some(i) = self.indice(s)
            && self.barre[i].scala != scala
        {
            self.barre[i].scala = scala.max(1);
            self.barre[i].vista = None;
            self.aggiorna();
        }
    }

    fn transform_changed(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_surface::WlSurface,
        _: wl_output::Transform,
    ) {
    }

    fn frame(&mut self, _: &Connection, _: &QueueHandle<Self>, s: &wl_surface::WlSurface, _: u32) {
        self.fotogramma(s);
    }

    fn surface_enter(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_surface::WlSurface,
        _: &wl_output::WlOutput,
    ) {
    }

    fn surface_leave(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_surface::WlSurface,
        _: &wl_output::WlOutput,
    ) {
    }
}

impl SeatHandler for App {
    fn seat_state(&mut self) -> &mut SeatState {
        &mut self.sedi
    }

    fn new_seat(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_seat::WlSeat) {}

    fn new_capability(
        &mut self,
        _: &Connection,
        qh: &QueueHandle<Self>,
        sede: wl_seat::WlSeat,
        c: Capability,
    ) {
        if c == Capability::Keyboard && self.tastiera.is_none() {
            let ciclo = self.ciclo.clone();
            let ripeti = Box::new(|app: &mut App, _: &_, e| app.tasto(&e));
            match self.sedi.get_keyboard_with_repeat(qh, &sede, None, ciclo, ripeti) {
                Ok(t) => self.tastiera = Some(t),
                Err(e) => eprintln!("trilands: tastiera non disponibile: {e}"),
            }
        }
        if c == Capability::Pointer
            && self.puntatore.is_none()
            && let Ok(p) = self.sedi.get_pointer(qh, &sede)
        {
            let forma = self.gestore_cursore.as_ref().map(|g| g.get_shape_device(&p, qh));
            self.puntatore = Some((p, forma));
        }
    }

    fn remove_capability(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: wl_seat::WlSeat,
        c: Capability,
    ) {
        if c == Capability::Keyboard
            && let Some(t) = self.tastiera.take()
            && t.version() >= 3
        {
            t.release();
        }
        if c == Capability::Pointer
            && let Some((p, forma)) = self.puntatore.take()
        {
            if let Some(f) = forma {
                f.destroy();
            }
            if p.version() >= 3 {
                p.release();
            }
        }
    }

    fn remove_seat(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_seat::WlSeat) {}
}

impl PointerHandler for App {
    fn pointer_frame(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_pointer::WlPointer,
        eventi: &[PointerEvent],
    ) {
        for e in eventi {
            let Some(i) = self.indice(&e.surface) else {
                self.puntatore_pannello(e);
                continue;
            };
            match e.kind {
                PointerEventKind::Enter { serial } => {
                    self.barre[i].puntatore = Some(e.position);
                    self.scorrimento = 0.0;
                    if let Some((_, Some(forma))) = &self.puntatore {
                        forma.set_shape(serial, Shape::Default);
                    }
                }
                PointerEventKind::Motion { .. } => self.barre[i].puntatore = Some(e.position),
                PointerEventKind::Leave { .. } => self.barre[i].puntatore = None,
                PointerEventKind::Press { button, .. } => {
                    let azione = zona(&self.barre[i].zone, e.position);
                    // un clic sulla barra chiude ciò che è aperto; su Isle ci pensa lei
                    let aperte = self.rapide_aperte().is_some();
                    if azione != Some(Azione::Isle) {
                        self.chiudi();
                    }
                    if let Some(Azione::App(k)) = azione {
                        self.clic_app(i, k, button);
                        continue;
                    }
                    if button != TASTO_SINISTRO {
                        continue;
                    }
                    match azione {
                        Some(Azione::Workspace(id)) => self.esegui(Action::FocusWorkspace {
                            reference: WorkspaceReferenceArg::Id(id),
                        }),
                        Some(Azione::Volume) => self.chiedi_volume(ComandoVolume::Muto),
                        Some(Azione::Isle) => self.clic_isle(i),
                        Some(Azione::Rapide) if !aperte => {
                            let u = self.barre[i].uscita.clone();
                            self.apri_rapide(&u);
                        }
                        Some(Azione::Rapide) => {}
                        Some(Azione::App(_)) | None => {}
                    }
                }
                PointerEventKind::Axis { vertical, .. } => {
                    // rotella: 120 per scatto; touchpad: circa 15 pixel
                    let passi = if vertical.value120 != 0 {
                        f64::from(vertical.value120) / 120.0
                    } else {
                        vertical.absolute / 15.0
                    };
                    self.rotella(i, passi);
                }
                _ => {}
            }
        }
        self.passaggio_isle();
        self.aggiorna();
        self.riarma();
    }
}

impl KeyboardHandler for App {
    fn enter(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_keyboard::WlKeyboard,
        _: &wl_surface::WlSurface,
        _: u32,
        _: &[u32],
        _: &[Keysym],
    ) {
    }

    fn leave(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_keyboard::WlKeyboard,
        _: &wl_surface::WlSurface,
        _: u32,
    ) {
    }

    fn press_key(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_keyboard::WlKeyboard,
        _: u32,
        e: KeyEvent,
    ) {
        self.tasto(&e);
    }

    fn repeat_key(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_keyboard::WlKeyboard,
        _: u32,
        e: KeyEvent,
    ) {
        self.tasto(&e);
    }

    fn release_key(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_keyboard::WlKeyboard,
        _: u32,
        _: KeyEvent,
    ) {
    }

    fn update_modifiers(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_keyboard::WlKeyboard,
        _: u32,
        m: Modifiers,
        _: RawModifiers,
        _: u32,
    ) {
        self.ctrl = m.ctrl;
    }
}

impl ShmHandler for App {
    fn shm_state(&mut self) -> &mut Shm {
        &mut self.shm
    }
}

/// Blur e viewport non mandano eventi che ci servano: se il compositor non
/// applica il blur, le isole restano semitrasparenti.
struct SenzaEventi;

macro_rules! senza_eventi {
    ($($oggetto:ty),*) => {$(
        impl Dispatch2<$oggetto, App> for SenzaEventi {
            fn event(
                &self,
                _: &mut App,
                _: &$oggetto,
                _: <$oggetto as Proxy>::Event,
                _: &Connection,
                _: &QueueHandle<App>,
            ) {
            }
        }
    )*};
}
senza_eventi!(GestoreSfocatura, Sfocatura, WpViewporter, WpViewport);

delegate_registry!(App);
smithay_client_toolkit::delegate_dispatch2!(App);

impl ProvidesRegistryState for App {
    fn registry(&mut self) -> &mut RegistryState {
        &mut self.registro
    }
    registry_handlers![OutputState, SeatState];
}
