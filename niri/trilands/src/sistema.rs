//! Batteria e rete da /sys e /proc, volume con wpctl: niente servizi in ascolto.

use std::fs;
use std::path::Path;
use std::process::Command;

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Batteria {
    pub percento: u8,
    pub in_carica: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Rete {
    Assente,
    Cavo,
    /// Segnale da 0 a 3.
    Wifi(u8),
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Volume {
    pub percento: u32,
    pub muto: bool,
}

fn leggi(p: &Path) -> String {
    fs::read_to_string(p).unwrap_or_default().trim().to_owned()
}

pub fn batteria() -> Option<Batteria> {
    let voci = fs::read_dir("/sys/class/power_supply").ok()?;
    let mut trovate: Vec<_> = voci
        .flatten()
        .map(|v| v.path())
        // "Device" sono mouse e cuffie
        .filter(|p| leggi(&p.join("type")) == "Battery" && leggi(&p.join("scope")) != "Device")
        .collect();
    trovate.sort();
    let p = trovate.first()?;
    Some(Batteria {
        percento: leggi(&p.join("capacity")).parse::<u8>().ok()?.min(100),
        in_carica: matches!(leggi(&p.join("status")).as_str(), "Charging" | "Full" | "Not charging"),
    })
}

/// Interfaccia della rotta predefinita (IPv4, poi IPv6).
fn interfaccia(route: &str, route6: &str) -> Option<String> {
    let v4 = route.lines().skip(1).find_map(|r| {
        let c: Vec<_> = r.split_whitespace().collect();
        (c.len() > 7 && c[1] == "00000000" && c[7] == "00000000").then(|| c[0].to_owned())
    });
    v4.or_else(|| {
        route6.lines().find_map(|r| {
            let c: Vec<_> = r.split_whitespace().collect();
            (c.len() > 9 && c[0].bytes().all(|b| b == b'0') && c[1] == "00" && c[9] != "lo")
                .then(|| c[9].to_owned())
        })
    })
}

fn segnale(wireless: &str, nome: &str) -> u8 {
    let qualita = wireless.lines().find_map(|r| {
        let (n, resto) = r.split_once(':')?;
        (n.trim() == nome)
            .then(|| resto.split_whitespace().nth(1)?.trim_end_matches('.').parse::<f64>().ok())?
    });
    // la qualità va da 0 a 70
    match qualita {
        Some(q) if q < 20.0 => 1,
        Some(q) if q < 45.0 => 2,
        _ => 3,
    }
}

pub fn rete() -> Rete {
    let l = |p: &str| fs::read_to_string(p).unwrap_or_default();
    match interfaccia(&l("/proc/net/route"), &l("/proc/net/ipv6_route")) {
        None => Rete::Assente,
        Some(n) if Path::new("/sys/class/net").join(&n).join("wireless").exists() => {
            Rete::Wifi(segnale(&l("/proc/net/wireless"), &n))
        }
        Some(_) => Rete::Cavo,
    }
}

const USCITA: &str = "@DEFAULT_AUDIO_SINK@";

pub enum ComandoVolume {
    Leggi,
    Muto,
    /// Punti percentuali.
    Cambia(i32),
    /// Percentuale.
    Metti(u32),
}

pub fn volume(c: &ComandoVolume) -> Option<Volume> {
    let esegui = |args: &[&str]| Command::new("wpctl").args(args).output().ok();
    match c {
        ComandoVolume::Leggi => {}
        ComandoVolume::Muto => {
            esegui(&["set-mute", USCITA, "toggle"]);
        }
        ComandoVolume::Metti(p) => {
            esegui(&["set-volume", USCITA, &format!("{}%", p.min(&100))]);
            if *p > 0 {
                esegui(&["set-mute", USCITA, "0"]);
            }
        }
        ComandoVolume::Cambia(d) => {
            let segno = if *d < 0 { '-' } else { '+' };
            esegui(&["set-volume", "-l", "1.0", USCITA, &format!("{}%{segno}", d.abs())]);
        }
    }
    analizza_volume(&String::from_utf8_lossy(&esegui(&["get-volume", USCITA])?.stdout))
}

/// `Volume: 0.45` oppure `Volume: 0.45 [MUTED]`
fn analizza_volume(s: &str) -> Option<Volume> {
    let v: f64 = s.strip_prefix("Volume:")?.split_whitespace().next()?.parse().ok()?;
    Some(Volume { percento: (v * 100.0).round() as u32, muto: s.contains("[MUTED]") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volume_di_wpctl() {
        assert_eq!(analizza_volume("Volume: 0.45\n"), Some(Volume { percento: 45, muto: false }));
        assert_eq!(analizza_volume("Volume: 1.00 [MUTED]"), Some(Volume { percento: 100, muto: true }));
        assert_eq!(analizza_volume(""), None);
    }

    #[test]
    fn rotta_predefinita() {
        let r = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\n\
                 docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\n\
                 wlp2s0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\n";
        assert_eq!(interfaccia(r, "").as_deref(), Some("wlp2s0"));
        assert_eq!(interfaccia("Iface\n", ""), None);
        let z = "0".repeat(32);
        let r6 = format!("{z} 00 {z} 00 fe80 00000400 00000001 00000000 00000003 eth0\n");
        assert_eq!(interfaccia("", &r6).as_deref(), Some("eth0"));
    }

    #[test]
    fn segnale_wifi() {
        let w = "Inter-| sta\n face | tus\nwlp2s0: 0000   30.  -70.  -256 0 0 0 0 0 0\n";
        assert_eq!(segnale(w, "wlp2s0"), 2);
        assert_eq!(segnale("", "wlp2s0"), 3);
    }
}
