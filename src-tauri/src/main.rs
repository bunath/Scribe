// Évite d'ouvrir une console en plus sous Windows en release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WindowEvent,
};
use tauri_plugin_window_state::StateFlags;

/// Vrai si l'app peut se remplacer elle-même (sous Linux : seulement l'AppImage).
#[tauri::command]
fn can_self_update() -> bool {
    !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some()
}

/// Relance l'app après l'installation d'une mise à jour.
#[tauri::command]
fn restart_app(app: AppHandle) {
    app.restart();
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let open =
                MenuItem::with_id(app, "open", "Ouvrir Martinews Scribe", true, None::<&str>)?;
            let devtools = MenuItem::with_id(
                app,
                "devtools",
                "Ouvrir la console (DevTools)",
                true,
                None::<&str>,
            )?;
            let quit = MenuItem::with_id(app, "quit", "Quitter complètement", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &devtools, &quit])?;
            let icon = app
                .default_window_icon()
                .cloned()
                .expect("icône de fenêtre manquante");
            let tray = TrayIconBuilder::new()
                .icon(icon)
                .tooltip("Martinews Scribe — transferts en arrière-plan")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main_window(app),
                    // Diagnostic : ouvre la console DevTools de la fenêtre
                    // principale (utile quand l'éditeur Word ne démarre pas).
                    "devtools" => {
                        if let Some(window) = app.get_webview_window("main") {
                            window.open_devtools();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;
            app.manage(tray);
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 2e lancement pendant que l'app vit dans le tray : la fenêtre
            // est masquée (fermeture vers le tray), unminimize + focus seuls
            // ne la réaffichent pas — il faut show() explicitement, sinon
            // le 2e lancement ne montre rien du tout.
            show_main_window(app);
        }))
        // LANCEMENT 2 : la visibilité n'est ni sauvegardée ni restaurée.
        // Fermer la fenêtre ne fait que la masquer (tray) ; avec le flag
        // VISIBLE, le plugin enregistrait visible:false à la fermeture puis
        // au quitter, et le lancement suivant restaurait une fenêtre masquée :
        // écran noir jusqu'à ce que React soit monté et appelle show().
        // Sans VISIBLE, la fenêtre suit toujours `visible: true` de
        // tauri.conf.json et le préboot s'affiche dès la création.
        // Taille / position / maximisé / plein écran restent restaurés.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    StateFlags::SIZE
                        | StateFlags::POSITION
                        | StateFlags::MAXIMIZED
                        | StateFlags::FULLSCREEN
                        | StateFlags::DECORATIONS,
                )
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![can_self_update, restart_app])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("erreur au lancement de Martinews Scribe");
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
