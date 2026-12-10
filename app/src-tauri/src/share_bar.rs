//! Windows : pendant un partage d'écran, WebView2 (Chromium) affiche sa propre barre
//! « tauri.localhost partage votre écran · Arrêter le partage · Masquer ». Discord (Electron) ne l'a pas,
//! et WebView2 n'a aucun réglage pour l'enlever. On la cache donc nous-mêmes, exactement comme son
//! bouton « Masquer » : le partage continue, Fiscord montre déjà « Ton écran est partagé ».
//! Seules les fenêtres du WebView2 lancé par Fiscord sont visées (pas celles d'autres applis).

/// Appelé par l'interface juste après le début d'un partage d'écran.
#[tauri::command]
pub fn hide_share_bar() {
    #[cfg(windows)]
    std::thread::spawn(win::watch);
}

#[cfg(windows)]
mod win {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{Duration, Instant};
    use windows::core::BOOL;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, ShowWindowAsync, SW_HIDE,
    };

    /// Un nouveau partage remplace la surveillance du précédent.
    static GEN: AtomicU32 = AtomicU32::new(0);

    struct Scan {
        pids: Vec<u32>,
        found: Vec<HWND>,
    }

    /// Surveille 20 s (la barre arrive juste après la fenêtre de choix) et cache chaque barre trouvée.
    pub fn watch() {
        let me = GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let start = Instant::now();
        let mut pids = Vec::new();
        while start.elapsed() < Duration::from_secs(20) && GEN.load(Ordering::SeqCst) == me {
            // Le WebView2 de Fiscord : msedgewebview2.exe lancé par notre processus.
            if pids.is_empty() {
                pids = webview_pids();
            }
            if !pids.is_empty() {
                let mut s = Scan { pids: pids.clone(), found: Vec::new() };
                unsafe {
                    let _ = EnumWindows(Some(each), LPARAM(&mut s as *mut Scan as isize));
                    for h in s.found {
                        let _ = ShowWindowAsync(h, SW_HIDE);
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(150));
        }
    }

    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let s = &mut *(l.0 as *mut Scan);
        if is_bar(h, &s.pids) {
            s.found.push(h);
        }
        BOOL(1)
    }

    unsafe fn is_bar(h: HWND, pids: &[u32]) -> bool {
        if !IsWindowVisible(h).as_bool() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if !pids.contains(&pid) {
            return false;
        }
        // Une barre, pas la fenêtre de choix de l'écran (bien plus haute).
        let mut r = RECT::default();
        if GetWindowRect(h, &mut r).is_err() || r.bottom - r.top <= 0 || r.bottom - r.top > 240 {
            return false;
        }
        let mut buf = [0u16; 512];
        let n = GetWindowTextW(h, &mut buf);
        if n <= 0 {
            return false;
        }
        let t = String::from_utf16_lossy(&buf[..n as usize]).to_lowercase();
        t.contains("tauri.localhost") || t.contains("localhost:") || t.contains("partage") || t.contains("sharing")
    }

    /// Processus msedgewebview2.exe dont le parent est Fiscord.
    fn webview_pids() -> Vec<u32> {
        let mut out = Vec::new();
        unsafe {
            let me = GetCurrentProcessId();
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut ok = Process32FirstW(snap, &mut e).is_ok();
            while ok {
                if e.th32ParentProcessID == me {
                    let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                    let name = String::from_utf16_lossy(&e.szExeFile[..len]).to_lowercase();
                    if name == "msedgewebview2.exe" {
                        out.push(e.th32ProcessID);
                    }
                }
                ok = Process32NextW(snap, &mut e).is_ok();
            }
            let _ = CloseHandle(snap);
        }
        out
    }
}
