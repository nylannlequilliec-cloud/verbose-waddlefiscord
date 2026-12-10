//! PC seulement (Windows, Mac, Linux) :
//! - icône dans la zone de notification : le × réduit Fiscord au lieu de le quitter (comme Discord),
//! - « appuyer pour parler » même quand Fiscord n'est pas au premier plan (en jeu),
//! - nombre de non-lus sur l'icône de la barre des tâches,
//! - lancement au démarrage de l'ordinateur.

use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Argument ajouté au lancement automatique : Fiscord démarre réduit dans la zone de notification.
pub const HIDDEN_ARG: &str = "--minimized";
const TRAY: &str = "main";

pub struct Desk {
    /// Le × réduit dans la zone de notification au lieu de quitter (réglage, allumé par défaut).
    close_to_tray: AtomicBool,
    /// L'icône de la zone de notification existe. Sans elle on ne cache jamais la fenêtre :
    /// on ne pourrait plus la rouvrir.
    tray: AtomicBool,
    /// Touche d'appuyer-pour-parler enregistrée en global (format « KeyV »).
    ptt: Mutex<Option<String>>,
}

/// Réaffiche la fenêtre principale (clic sur l'icône, « Ouvrir Fiscord », 2e lancement).
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn setup<R: Runtime>(app: &tauri::App<R>) {
    let tray = match build_tray(app) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("zone de notification indisponible : {e}");
            false
        }
    };
    app.manage(Desk { close_to_tray: AtomicBool::new(true), tray: AtomicBool::new(tray), ptt: Mutex::new(None) });
    // Lancé avec Windows : on reste discret dans la zone de notification.
    if tray && std::env::args().any(|a| a == HIDDEN_ARG) {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.hide();
        }
    }
}

fn build_tray<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Ouvrir Fiscord", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quitter Fiscord", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut b = TrayIconBuilder::with_id(TRAY)
        .tooltip("Fiscord")
        .menu(&menu)
        // Clic gauche : rouvre la fenêtre. Clic droit : le menu.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.build(app)?;
    Ok(())
}

/// × de la fenêtre (ou Alt+F4) : on cache au lieu de quitter, si le réglage est allumé.
pub fn on_window_event<R: Runtime>(w: &tauri::Window<R>, e: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = e {
        let Some(st) = w.try_state::<Desk>() else { return };
        if w.label() == "main" && st.tray.load(Relaxed) && st.close_to_tray.load(Relaxed) {
            api.prevent_close();
            let _ = w.hide();
        }
    }
}

/// Réglage « Fermer = réduire dans la barre des tâches ». Renvoie false si l'icône n'existe pas
/// (le × quitte alors vraiment).
#[tauri::command]
pub fn set_close_to_tray(st: State<'_, Desk>, on: bool) -> bool {
    st.close_to_tray.store(on, Relaxed);
    st.tray.load(Relaxed)
}

/// Appuyer pour parler hors de Fiscord : enregistre la touche en global (None = retire).
/// Envoie l'événement « ptt » (true = appuyée, false = relâchée) à la page.
#[tauri::command]
pub fn set_ptt_key(app: AppHandle, st: State<'_, Desk>, key: Option<String>) -> Result<(), String> {
    let gs = app.global_shortcut();
    let mut cur = st.ptt.lock().map_err(|e| e.to_string())?;
    if *cur == key {
        return Ok(());
    }
    if let Some(old) = cur.take() {
        let _ = gs.unregister(old.as_str());
    }
    if let Some(k) = key {
        gs.on_shortcut(k.as_str(), |app, _, ev| {
            let _ = app.emit("ptt", ev.state == ShortcutState::Pressed);
        })
        .map_err(|e| e.to_string())?;
        *cur = Some(k);
    }
    Ok(())
}

/// Lancement au démarrage de l'ordinateur : `on` = Some(..) pour changer, None pour lire.
#[tauri::command]
pub fn autostart(app: AppHandle, on: Option<bool>) -> Result<bool, String> {
    let m = app.autolaunch();
    match on {
        Some(true) => m.enable().map_err(|e| e.to_string())?,
        Some(false) => m.disable().map_err(|e| e.to_string())?,
        None => {}
    }
    m.is_enabled().map_err(|e| e.to_string())
}

/// Non-lus sur l'icône de la barre des tâches (Windows : petite pastille dessinée par la page,
/// en RGBA `size`×`size`) et dans l'info-bulle de la zone de notification.
#[tauri::command]
pub fn set_unread(app: AppHandle, count: u32, icon: Option<Vec<u8>>, size: u32) {
    if let Some(w) = app.get_webview_window("main") {
        #[cfg(windows)]
        {
            let img = icon
                .filter(|b| count > 0 && size > 0 && size <= 64 && b.len() == (size * size * 4) as usize)
                .map(|b| tauri::image::Image::new_owned(b, size, size));
            let _ = w.set_overlay_icon(img);
        }
        #[cfg(not(windows))]
        {
            let _ = (&icon, size);
            let _ = w.set_badge_count(if count > 0 { Some(count as i64) } else { None });
        }
    }
    if let Some(t) = app.tray_by_id(TRAY) {
        let tip = match count {
            0 => "Fiscord".to_string(),
            1 => "Fiscord · 1 message non lu".to_string(),
            n => format!("Fiscord · {n} messages non lus"),
        };
        let _ = t.set_tooltip(Some(tip));
    }
}
