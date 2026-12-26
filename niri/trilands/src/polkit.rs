//! L'agente di polkit: chi chiede la password quando un'app vuole fare qualcosa
//! da amministratore.
//!
//! La password non viene mai controllata qui. La verifica PAM la fa l'helper di
//! polkit, che gira come root e ne comunica l'esito direttamente a polkitd: qui la
//! si scrive sul suo ingresso (mai tra gli argomenti di un comando) e si azzera.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use calloop::channel::Sender;
use futures_lite::StreamExt;
use zbus::fdo::DBusProxy;
use zbus::message::Header;
use zbus::names::BusName;
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};
use zbus::{Connection, interface};
use zeroize::Zeroizing;

use crate::Messaggio;

const AUTORITA: &str = "org.freedesktop.PolicyKit1";
const AGENTE: &str = "/org/hyprgnome/trilands/PolkitAgent";
const PRESA: &str = "/run/polkit/agent-helper.socket";
const HELPER: [&str; 3] = [
    "/usr/lib/polkit-1/polkit-agent-helper-1",
    "/usr/libexec/polkit-agent-helper-1",
    "/usr/lib/policykit-1/polkit-agent-helper-1",
];
/// PAM accetta risposte fino a 512 byte, terminatore compreso.
const MASSIMO: usize = 510;

/// Una password in scrittura. La memoria è tutta riservata all'inizio, così non
/// ne restano copie ingrandendola, e si azzera quando sparisce.
pub struct Segreto(Zeroizing<Vec<u8>>);

impl Default for Segreto {
    fn default() -> Self {
        Self(Zeroizing::new(Vec::with_capacity(MASSIMO + 1)))
    }
}

impl Segreto {
    pub fn aggiungi(&mut self, s: &str) {
        for c in s.chars().filter(|c| !c.is_control()) {
            if self.0.len() + c.len_utf8() <= MASSIMO {
                self.0.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
            }
        }
    }

    pub fn togli(&mut self) {
        // i byte 10xxxxxx continuano un carattere
        while self.0.pop().is_some_and(|b| b & 0xc0 == 0x80) {}
    }

    pub fn svuota(&mut self) {
        *self = Self::default();
    }

    pub fn lettere(&self) -> usize {
        self.testo().chars().count()
    }

    pub fn testo(&self) -> &str {
        std::str::from_utf8(&self.0).unwrap_or_default()
    }
}

/// Nome di chi può autorizzare.
#[derive(Clone, PartialEq, Debug)]
pub struct Utente(pub String);

pub struct Richiesta {
    pub cookie: String,
    pub messaggio: String,
    pub azione: String,
    pub utenti: Vec<Utente>,
    /// true: autorizzato; false o chiuso: annullato.
    pub fine: async_channel::Sender<bool>,
}

pub enum Notizia {
    Nuova(Richiesta),
    Annullata(String),
    /// Dalla conversazione con questo numero.
    Pam(u64, Pam),
}

#[derive(PartialEq, Debug)]
pub enum Pam {
    /// `true`: ciò che si scrive non va mostrato.
    Chiede(String, bool),
    Informa(String),
    Errore(String),
    Riuscito,
    Fallito,
}

// ── Lato polkitd ────────────────────────────────────────────────────────────

#[derive(Debug, zbus::DBusError)]
#[zbus(prefix = "org.freedesktop.PolicyKit1.Error")]
enum Errore {
    #[zbus(error)]
    ZBus(zbus::Error),
    Failed(String),
    Cancelled(String),
    NotAuthorized(String),
}

struct Agente {
    conn: Connection,
    tx: Sender<Messaggio>,
}

impl Agente {
    /// Solo polkitd può far comparire la richiesta.
    async fn da_polkit(&self, h: &Header<'_>) -> Result<(), Errore> {
        let nome = BusName::try_from(AUTORITA).map_err(|e| Errore::Failed(e.to_string()))?;
        let dbus = DBusProxy::new(&self.conn).await?;
        let vero = dbus.get_name_owner(nome).await.map_err(|e| Errore::Failed(e.to_string()))?;
        if h.sender().is_some_and(|s| *s == *vero) {
            Ok(())
        } else {
            Err(Errore::NotAuthorized("chiamata non da polkitd".into()))
        }
    }
}

#[interface(name = "org.freedesktop.PolicyKit1.AuthenticationAgent")]
impl Agente {
    /// Risponde solo a richiesta conclusa: polkit aspetta.
    #[allow(clippy::too_many_arguments)]
    async fn begin_authentication(
        &self,
        azione: String,
        messaggio: String,
        _icona: String,
        _dettagli: HashMap<String, String>,
        cookie: String,
        identita: Vec<(String, HashMap<String, OwnedValue>)>,
        #[zbus(header)] h: Header<'_>,
    ) -> Result<(), Errore> {
        self.da_polkit(&h).await?;
        let io = rustix::process::getuid().as_raw();
        let mut uid: Vec<u32> = identita
            .iter()
            .filter(|(tipo, _)| tipo == "unix-user")
            .filter_map(|(_, d)| u32::try_from(d.get("uid")?).ok())
            .collect();
        // prima io, se posso autorizzare; root per ultimo
        uid.sort_by_key(|u| (*u != io, *u == 0));
        let utenti: Vec<Utente> = uid.into_iter().filter_map(nome_utente).map(Utente).collect();
        if utenti.is_empty() || cookie.contains('\n') {
            return Err(Errore::Failed("nessun utente può autorizzare".into()));
        }
        let (fine, esito) = async_channel::bounded(1);
        let r = Richiesta { cookie, messaggio, azione, utenti, fine };
        let _ = self.tx.send(Messaggio::Polkit(Notizia::Nuova(r)));
        match esito.recv().await {
            Ok(true) => Ok(()),
            _ => Err(Errore::Cancelled("annullata".into())),
        }
    }

    async fn cancel_authentication(
        &self,
        cookie: String,
        #[zbus(header)] h: Header<'_>,
    ) -> Result<(), Errore> {
        self.da_polkit(&h).await?;
        let _ = self.tx.send(Messaggio::Polkit(Notizia::Annullata(cookie)));
        Ok(())
    }
}

/// `id` conosce anche gli utenti di rete, che in /etc/passwd non ci sono.
fn nome_utente(uid: u32) -> Option<String> {
    let o = Command::new("id").args(["-nu", "--", &uid.to_string()]).output().ok()?;
    let nome = String::from_utf8(o.stdout).ok()?.trim().to_owned();
    (o.status.success() && !nome.is_empty()).then_some(nome)
}

/// La sessione grafica dell'utente, come la intende polkit.
async fn sessione(conn: &Connection) -> Option<String> {
    let r = conn
        .call_method(
            Some("org.freedesktop.login1"),
            "/org/freedesktop/login1/user/self",
            Some("org.freedesktop.DBus.Properties"),
            "Get",
            &("org.freedesktop.login1.User", "Display"),
        )
        .await;
    r.ok()
        .and_then(|m| m.body().deserialize::<OwnedValue>().ok())
        .and_then(|v| <(String, OwnedObjectPath)>::try_from(v).ok())
        .map(|(id, _)| id)
        .filter(|id| !id.is_empty())
        .or_else(|| std::env::var("XDG_SESSION_ID").ok())
}

async fn registra(conn: &Connection) -> zbus::Result<()> {
    let id = sessione(conn).await.ok_or_else(|| zbus::Error::Failure("nessuna sessione grafica".into()))?;
    let soggetto = ("unix-session", HashMap::from([("session-id", Value::from(id))]));
    let lingua = std::env::var("LANG").unwrap_or_else(|_| "C".into());
    conn.call_method(
        Some(AUTORITA),
        "/org/freedesktop/PolicyKit1/Authority",
        Some("org.freedesktop.PolicyKit1.Authority"),
        "RegisterAuthenticationAgent",
        &(soggetto, lingua, AGENTE),
    )
    .await?;
    Ok(())
}

pub fn avvia(tx: Sender<Messaggio>) {
    let _ = std::thread::Builder::new().name("agente".into()).spawn(move || {
        let esito = zbus::block_on(async { servi(Connection::system().await?, tx).await });
        if let Err(e) = esito {
            eprintln!("trilands: non posso chiedere le password di sistema: {e}");
        }
    });
}

/// Registra l'agente, e lo registra di nuovo se polkitd si riavvia.
async fn servi(conn: Connection, tx: Sender<Messaggio>) -> zbus::Result<()> {
    conn.object_server().at(AGENTE, Agente { conn: conn.clone(), tx }).await?;
    let dbus = DBusProxy::new(&conn).await?;
    let mut cambi = dbus.receive_name_owner_changed_with_args(&[(0, AUTORITA)]).await?;
    let prova = async || {
        if let Err(e) = registra(&conn).await {
            eprintln!("trilands: non posso chiedere le password di sistema: {e}");
        }
    };
    prova().await;
    while let Some(c) = cambi.next().await {
        if c.args().is_ok_and(|a| a.new_owner().is_some()) {
            prova().await;
        }
    }
    Ok(())
}

// ── Lato PAM ────────────────────────────────────────────────────────────────

/// Una conversazione con l'helper: un solo tentativo.
pub struct Conversazione {
    pub numero: u64,
    ingresso: Box<dyn Write>,
    presa: Option<UnixStream>,
    figlio: Option<Arc<Mutex<Child>>>,
}

impl Conversazione {
    pub fn apri(numero: u64, utente: &Utente, cookie: &str, tx: Sender<Messaggio>) -> std::io::Result<Self> {
        // la presa c'è dalle versioni di polkit senza helper setuid
        let (mut c, uscita, figlio): (Self, Box<dyn std::io::Read + Send>, _) = match UnixStream::connect(PRESA) {
            Ok(mut p) => {
                p.write_all(format!("{}\n", utente.0).as_bytes())?;
                let c = Self { numero, ingresso: Box::new(p.try_clone()?), presa: Some(p.try_clone()?), figlio: None };
                (c, Box::new(p), None)
            }
            Err(_) => {
                let helper = HELPER.iter().find(|h| Path::new(h).exists());
                let helper = helper.ok_or_else(|| std::io::Error::other("manca polkit-agent-helper-1"))?;
                let mut f = Command::new(helper)
                    .arg(&utente.0)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .spawn()?;
                let mancante = || std::io::Error::other("helper senza ingresso o uscita");
                let ingresso = Box::new(f.stdin.take().ok_or_else(mancante)?);
                let uscita = Box::new(f.stdout.take().ok_or_else(mancante)?);
                let f = Arc::new(Mutex::new(f));
                (Self { numero, ingresso, presa: None, figlio: Some(f.clone()) }, uscita, Some(f))
            }
        };
        c.ingresso.write_all(format!("{cookie}\n").as_bytes())?;
        std::thread::Builder::new().name("polkit".into()).spawn(move || {
            let mut esito = Pam::Fallito;
            for riga in BufReader::new(uscita).lines().map_while(Result::ok) {
                match leggi_riga(&riga) {
                    Some(e @ (Pam::Riuscito | Pam::Fallito)) => {
                        esito = e;
                        break;
                    }
                    Some(e) => {
                        let _ = tx.send(Messaggio::Polkit(Notizia::Pam(numero, e)));
                    }
                    None => {}
                }
            }
            let _ = tx.send(Messaggio::Polkit(Notizia::Pam(numero, esito)));
            // l'uscita è chiusa: sta finendo, l'attesa è breve
            if let Some(f) = figlio
                && let Ok(mut f) = f.lock()
            {
                let _ = f.wait();
            }
        })?;
        Ok(c)
    }

    pub fn rispondi(&mut self, s: &Segreto) -> std::io::Result<()> {
        let mut riga = Zeroizing::new(Vec::with_capacity(MASSIMO + 1));
        riga.extend_from_slice(&s.0);
        riga.push(b'\n');
        self.ingresso.write_all(&riga)?;
        self.ingresso.flush()
    }
}

impl Drop for Conversazione {
    fn drop(&mut self) {
        if let Some(p) = &self.presa {
            let _ = p.shutdown(Shutdown::Both);
        }
        // potrebbe aspettare un'impronta: con l'annullamento deve finire subito
        if let Some(f) = &self.figlio
            && let Ok(mut f) = f.try_lock()
        {
            let _ = f.kill();
        }
    }
}

fn leggi_riga(riga: &str) -> Option<Pam> {
    let riga = senza_escape(riga);
    let (tipo, testo) = riga.split_once(' ').unwrap_or((&riga, ""));
    let testo = testo.trim().to_owned();
    Some(match tipo {
        "PAM_PROMPT_ECHO_OFF" => Pam::Chiede(testo, true),
        "PAM_PROMPT_ECHO_ON" => Pam::Chiede(testo, false),
        "PAM_TEXT_INFO" => Pam::Informa(testo),
        "PAM_ERROR_MSG" => Pam::Errore(testo),
        "SUCCESS" => Pam::Riuscito,
        "FAILURE" => Pam::Fallito,
        _ => return None,
    })
}

/// Il contrario di g_strescape: \n, \", \\ e i byte non ASCII come \303.
fn senza_escape(s: &str) -> String {
    let b = s.as_bytes();
    let mut v = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'\\' || i + 1 == b.len() {
            v.push(b[i]);
            i += 1;
            continue;
        }
        i += 1;
        let cifre = b[i..].iter().take(3).take_while(|c| (b'0'..=b'7').contains(c)).count();
        if cifre > 0 {
            v.push(b[i..i + cifre].iter().fold(0u32, |n, c| n * 8 + u32::from(c - b'0')) as u8);
            i += cifre;
        } else {
            v.push(match b[i] {
                b'n' | b't' | b'r' | b'b' | b'f' | b'v' => b' ',
                c => c,
            });
            i += 1;
        }
    }
    String::from_utf8_lossy(&v).into_owned()
}

/// Ciò che la finestra della password mostra.
pub struct Accesso {
    pub richiesta: Richiesta,
    pub utente: usize,
    pub segreto: Segreto,
    pub invito: Option<(String, bool)>,
    pub avviso: String,
    pub errore: bool,
    /// L'avviso viene da questa conversazione.
    spiegato: bool,
    pub tentativi: u32,
    pub conversazione: Option<Conversazione>,
}

pub const TENTATIVI: u32 = 3;
const CONTROLLO: &str = "Controllo…";

impl Accesso {
    pub fn nuovo(richiesta: Richiesta) -> Self {
        Self {
            richiesta,
            utente: 0,
            segreto: Segreto::default(),
            invito: None,
            avviso: String::new(),
            errore: false,
            spiegato: false,
            tentativi: 0,
            conversazione: None,
        }
    }

    /// PAM può spiegarsi in più messaggi di fila: si leggono tutti.
    fn spiega(&mut self, t: &str, errore: bool) {
        if !std::mem::replace(&mut self.spiegato, true) {
            self.avviso.clear();
        }
        self.avviso = format!("{} {t}", self.avviso).trim().to_owned();
        self.errore = errore;
    }

    pub fn termina(&mut self) {
        self.richiesta.fine.close();
        self.conversazione = None;
        self.invito = None;
        self.segreto.svuota();
    }

    pub fn avvia(&mut self, numero: u64, tx: Sender<Messaggio>) {
        self.invito = None;
        self.spiegato = false;
        self.segreto.svuota();
        self.conversazione = None;
        let u = &self.richiesta.utenti[self.utente];
        match Conversazione::apri(numero, u, &self.richiesta.cookie, tx) {
            Ok(c) => self.conversazione = Some(c),
            Err(e) => {
                eprintln!("trilands: helper di polkit: {e}");
                (self.avviso, self.errore) = ("L'autenticazione di sistema non risponde".into(), true);
            }
        }
    }

    pub fn conferma(&mut self) {
        if self.invito.is_none() {
            return;
        }
        if let Some(c) = &mut self.conversazione
            && c.rispondi(&self.segreto).is_ok()
        {
            self.invito = None;
            self.spiegato = false;
            (self.avviso, self.errore) = (CONTROLLO.into(), false);
        }
        self.segreto.svuota();
    }

    /// `Some(esito)` quando la richiesta è conclusa; `riprova` se serve un'altra
    /// conversazione.
    pub fn pam(&mut self, p: Pam) -> Esito {
        match p {
            Pam::Chiede(t, nascosto) => {
                self.invito = Some((t, nascosto));
                // ciò che PAM ha appena spiegato (account bloccato…) resta leggibile
                if self.avviso == CONTROLLO {
                    self.avviso.clear();
                }
            }
            Pam::Informa(t) => self.spiega(&t, false),
            Pam::Errore(t) => self.spiega(&t, true),
            Pam::Riuscito => return Esito::Concluso(true),
            Pam::Fallito => {
                self.tentativi += 1;
                if self.tentativi >= TENTATIVI {
                    return Esito::Concluso(false);
                }
                if self.avviso.is_empty() || self.avviso == CONTROLLO {
                    self.avviso = "Non ha funzionato: riprova".into();
                }
                self.errore = true;
                return Esito::Riprova;
            }
        }
        Esito::Continua
    }
}

#[derive(PartialEq, Debug)]
pub enum Esito {
    Continua,
    Riprova,
    Concluso(bool),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segreto() {
        let mut s = Segreto::default();
        let dove = s.0.as_ptr();
        s.aggiungi("caffè\n🙂");
        assert_eq!((s.testo(), s.lettere()), ("caffè🙂", 6));
        s.togli();
        s.togli();
        assert_eq!(s.testo(), "caff");
        s.aggiungi(&"x".repeat(2000));
        assert_eq!(s.testo().len(), MASSIMO);
        assert_eq!(s.0.as_ptr(), dove); // mai spostata: nessuna copia in giro
        for _ in 0..600 {
            s.togli();
        }
        assert_eq!(s.lettere(), 0);
    }

    #[test]
    fn righe_dell_helper() {
        assert_eq!(leggi_riga("PAM_PROMPT_ECHO_OFF Password: "), Some(Pam::Chiede("Password:".into(), true)));
        assert_eq!(leggi_riga(r#"PAM_ERROR_MSG perch\303\251 \"no\""#), Some(Pam::Errore("perché \"no\"".into())));
        assert_eq!(leggi_riga("SUCCESS"), Some(Pam::Riuscito));
        assert_eq!(leggi_riga("PAM_BOH x"), None);
        assert_eq!(senza_escape("a\\"), "a\\");
    }

    #[test]
    fn tre_tentativi() {
        let (fine, _r) = async_channel::bounded(1);
        let r = Richiesta { cookie: "c".into(), messaggio: String::new(), azione: String::new(), utenti: vec![Utente("x".into())], fine };
        let mut a = Accesso::nuovo(r);
        assert_eq!(a.pam(Pam::Fallito), Esito::Riprova);
        assert_eq!(a.pam(Pam::Chiede("Password:".into(), true)), Esito::Continua);
        assert!(a.errore && !a.avviso.is_empty()); // l'errore resta mentre si riscrive
        a.pam(Pam::Informa("Account".into()));
        a.pam(Pam::Informa("bloccato".into()));
        a.pam(Pam::Chiede("Password:".into(), true));
        assert_eq!(a.pam(Pam::Fallito), Esito::Riprova);
        assert_eq!(a.avviso, "Account bloccato");
        assert_eq!(a.pam(Pam::Fallito), Esito::Concluso(false));
    }
}
