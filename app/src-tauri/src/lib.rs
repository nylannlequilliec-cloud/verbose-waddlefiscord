//! Cœur natif de Fiscord (Tauri 2). Au jalon 1, l'interface parle directement au serveur
//! (HTTP + WebSocket). Les morceaux natifs arrivent ensuite ici : notifications, cache des
//! images, compression des photos avant envoi, raccourcis globaux (appuyer pour parler)…

use tauri::webview::{PermissionKind, PermissionResponse};

#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// Ouvre la page du système qui autorise (ou bloque) le micro pour les applis.
/// Utile quand c'est Windows lui-même qui coupe le micro, pas Fiscord.
#[tauri::command]
fn open_mic_settings() -> Result<(), String> {
    #[cfg(windows)]
    let url = Some("ms-settings:privacy-microphone");
    #[cfg(target_os = "macos")]
    let url = Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
    #[cfg(not(any(windows, target_os = "macos")))]
    let url: Option<&str> = None;
    match url {
        Some(u) => tauri_plugin_opener::open_url(u, None::<&str>).map_err(|e| e.to_string()),
        None => Err("Réglage non disponible sur ce système".into()),
    }
}

/// Comme Discord : l'app ne demande jamais le micro (ni la caméra) à la page, elle l'autorise
/// directement. C'est le système (Windows, Android) qui garde le dernier mot.
fn media_permission<R: tauri::Runtime>(_: tauri::Webview<R>, kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Allow,
        _ => PermissionResponse::Default,
    }
}

/// WebView2 retient un « Bloquer » cliqué une fois, et ne redemande plus jamais : le micro restait
/// refusé pour toujours. Au démarrage, on remet micro et caméra sur « Autoriser » pour notre page.
#[cfg(windows)]
fn unblock_media(app: &tauri::App) {
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile4, ICoreWebView2_13, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::SetPermissionStateCompletedHandler;
    use windows::core::{Interface, HSTRING};

    let Some(win) = app.get_webview_window("main") else { return };
    // Adresse de la page : http://tauri.localhost en version installée, le serveur Vite en dev.
    let mut origins = vec!["http://tauri.localhost".to_string(), "https://tauri.localhost".to_string()];
    if let Some(dev) = &app.config().build.dev_url {
        origins.push(dev.origin().ascii_serialization());
    }
    if let Ok(u) = win.url() {
        origins.push(u.origin().ascii_serialization());
    }
    origins.retain(|o| o.starts_with("http"));
    origins.sort();
    origins.dedup();

    let _ = win.with_webview(move |wv| unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        // ICoreWebView2Profile4 : WebView2 récent (2023+). Sinon on ne peut rien effacer, tant pis.
        let Ok(profile) = core.cast::<ICoreWebView2_13>().and_then(|c| c.Profile()) else { return };
        let Ok(profile) = profile.cast::<ICoreWebView2Profile4>() else { return };
        for origin in &origins {
            let origin = HSTRING::from(origin.as_str());
            for kind in [COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_KIND_CAMERA] {
                let done = SetPermissionStateCompletedHandler::create(Box::new(|_| Ok(())));
                let _ = profile.SetPermissionState(kind, &origin, COREWEBVIEW2_PERMISSION_STATE_ALLOW, &done);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .on_permission_request(media_permission);
    // Mise à jour en un clic sur PC (comme Discord) : télécharge, installe, relance.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    builder
        .setup(|_app| {
            #[cfg(windows)]
            unblock_media(_app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![app_version, open_mic_settings])
        .run(tauri::generate_context!())
        .expect("impossible de lancer Fiscord");
}
