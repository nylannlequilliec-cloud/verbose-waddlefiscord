//! Cœur natif de Fiscord (Tauri 2). Au jalon 1, l'interface parle directement au serveur
//! (HTTP + WebSocket). Les morceaux natifs arrivent ensuite ici : notifications, cache des
//! images, compression des photos avant envoi, raccourcis globaux (appuyer pour parler)…

#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![app_version])
        .run(tauri::generate_context!())
        .expect("impossible de lancer Fiscord");
}
