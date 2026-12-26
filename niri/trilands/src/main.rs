//! Barra a tre isole per niri. Disegna in memoria condivisa, senza GPU né
//! toolkit, e si sveglia solo quando cambia qualcosa.
//!
//! SIGUSR1: rilegge il volume (lo mandano le scorciatoie in config.kdl).

mod disegno;
mod sistema;
mod stile;

use std::sync::mpsc;
use std::time::Duration;

use calloop::channel::{self, Channel, Sender};
use calloop::signals::{Signal, Signals};
use calloop::timer::{TimeoutAction, Timer};
use calloop::{EventLoop, LoopSignal};
use chrono::{Local, Locale, Timelike};
use niri_ipc::state::{EventStreamState, EventStreamStatePart};
use niri_ipc::{Action, Event, Request, WorkspaceReferenceArg, socket::Socket};
use smithay_client_toolkit::compositor::{CompositorHandler, CompositorState, Region};
use smithay_client_toolkit::dispatch2::Dispatch2;
use smithay_client_toolkit::output::{OutputHandler, OutputState};
use smithay_client_toolkit::reexports::calloop_wayland_source::WaylandSource;
use smithay_client_toolkit::reexports::client::{
    Connection, Proxy, QueueHandle,
    globals::registry_queue_init,
    protocol::{wl_output, wl_pointer, wl_seat, wl_shm, wl_surface},
};
use smithay_client_toolkit::reexports::protocols::wp::cursor_shape::v1::client::wp_cursor_shape_device_v1::{
    Shape, WpCursorShapeDeviceV1,
};
use smithay_client_toolkit::registry::{ProvidesRegistryState, RegistryState};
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

use disegno::{Azione, Punto, Rett, Vista};
use sistema::{Batteria, ComandoVolume, Rete, Volume};
use stile::Stile;

type Errore = Box<dyn std::error::Error>;

const TASTO_SINISTRO: u32 = 0x110;

enum Messaggio {
    Niri(Box<Event>),
    NiriFinito,
    Volume(Option<Volume>),
}

struct Barra {
    uscita: wl_output::WlOutput,
    nome: Option<String>,
    layer: LayerSurface,
    sfocatura: Option<Sfocatura>,
    larghezza: u32,
    scala: i32,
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
}

fn main() -> Result<(), Errore> {
    let mut ciclo: EventLoop<App> = EventLoop::try_new()?;
    // prima dei thread: ereditano la maschera, e il segnale arriva solo qui
    let segnali = Signals::new(&[Signal::SIGUSR1])?;

    let conn = Connection::connect_to_env()?;
    let (globali, coda) = registry_queue_init(&conn)?;
    let qh = coda.handle();
    WaylandSource::new(conn, coda).insert(ciclo.handle()).map_err(|e| e.error)?;

    let (tx, rx): (Sender<Messaggio>, Channel<Messaggio>) = channel::channel();
    ascolta_niri(tx.clone())?;
    let comandi_volume = servizio_volume(tx);
    ciclo.handle().insert_source(rx, |e, (), app| {
        if let channel::Event::Msg(m) = e {
            app.messaggio(m);
        }
    }).map_err(|e| e.error)?;
    ciclo.handle().insert_source(segnali, |_, (), app| app.chiedi_volume(ComandoVolume::Leggi)).map_err(|e| e.error)?;
    ciclo.handle().insert_source(Timer::immediate(), |_, (), app| {
        TimeoutAction::ToDuration(app.battito())
    }).map_err(|e| e.error)?;

    let shm = Shm::bind(&globali, &qh)?;
    let stile = Stile::leggi();
    let mut app = App {
        registro: RegistryState::new(&globali),
        sedi: SeatState::new(&globali, &qh),
        uscite: OutputState::new(&globali, &qh),
        compositore: CompositorState::bind(&globali, &qh)?,
        layer_shell: LayerShell::bind(&globali, &qh)?,
        pool: SlotPool::new(4096, &shm)?,
        shm,
        gestore_sfocatura: stile.blur.then(|| globali.bind(&qh, 1..=1, DatiSfocatura).ok()).flatten(),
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
    };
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
        for c in rx {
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
            Messaggio::Volume(v) => self.volume = v,
        }
        self.aggiorna();
    }

    fn chiedi_volume(&self, c: ComandoVolume) {
        let _ = self.comandi_volume.send(c);
    }

    /// Orologio, batteria e rete; restituisce quando ripassare.
    fn battito(&mut self) -> Duration {
        self.batteria = sistema::batteria();
        self.rete = sistema::rete();
        let secondo = u64::from(Local::now().second());
        if secondo < 10 {
            self.chiedi_volume(ComandoVolume::Leggi);
        }
        self.aggiorna();
        Duration::from_secs((60 - secondo.min(59)).min(10))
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
            rete: self.rete,
            volume: self.volume,
            batteria: self.batteria,
            sopra: b.puntatore.and_then(|p| zona(&b.zone, p)),
        }
    }

    fn aggiorna(&mut self) {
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
            None => {}
        }
    }
}

fn zona(zone: &[(Rett, Azione)], p: (f64, f64)) -> Option<Azione> {
    zone.iter().find(|(r, _)| r.contiene(p)).map(|(_, a)| *a)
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
            .map(|g| g.get_background_effect(&superficie, qh, DatiSfocatura));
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
        self.barre.retain(|b| b.layer.wl_surface() != layer.wl_surface());
    }

    fn configure(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        layer: &LayerSurface,
        c: LayerSurfaceConfigure,
        _: u32,
    ) {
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

    fn frame(&mut self, _: &Connection, _: &QueueHandle<Self>, _: &wl_surface::WlSurface, _: u32) {}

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
            let Some(i) = self.indice(&e.surface) else { continue };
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
                PointerEventKind::Press { button: TASTO_SINISTRO, .. } => {
                    match zona(&self.barre[i].zone, e.position) {
                        Some(Azione::Workspace(id)) => self.esegui(Action::FocusWorkspace {
                            reference: WorkspaceReferenceArg::Id(id),
                        }),
                        Some(Azione::Volume) => self.chiedi_volume(ComandoVolume::Muto),
                        None => {}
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
        self.aggiorna();
    }
}

impl ShmHandler for App {
    fn shm_state(&mut self) -> &mut Shm {
        &mut self.shm
    }
}

/// Il blur non manda eventi che ci servano: se il compositor non lo applica,
/// le isole restano semitrasparenti.
struct DatiSfocatura;

impl Dispatch2<GestoreSfocatura, App> for DatiSfocatura {
    fn event(
        &self,
        _: &mut App,
        _: &GestoreSfocatura,
        _: <GestoreSfocatura as Proxy>::Event,
        _: &Connection,
        _: &QueueHandle<App>,
    ) {
    }
}

impl Dispatch2<Sfocatura, App> for DatiSfocatura {
    fn event(
        &self,
        _: &mut App,
        _: &Sfocatura,
        _: <Sfocatura as Proxy>::Event,
        _: &Connection,
        _: &QueueHandle<App>,
    ) {
    }
}

delegate_registry!(App);
smithay_client_toolkit::delegate_dispatch2!(App);

impl ProvidesRegistryState for App {
    fn registry(&mut self) -> &mut RegistryState {
        &mut self.registro
    }
    registry_handlers![OutputState, SeatState];
}
