//! The macOS menu bar.
//!
//! Tauri's default menu binds ⌘W to "Close Window", but in this app ⌘W closes a tab. This is
//! the default menu without that item. The Edit menu must stay: on a Mac, copy and paste
//! shortcuts work through it.

use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem as Item, Submenu};
use tauri::{AppHandle, Wry};

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let about = AboutMetadata {
        name: Some("Intalix Studio".to_owned()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "Intalix Studio",
                true,
                &[
                    &Item::about(app, None, Some(about))?,
                    &Item::separator(app)?,
                    &Item::services(app, None)?,
                    &Item::separator(app)?,
                    &Item::hide(app, None)?,
                    &Item::hide_others(app, None)?,
                    &Item::show_all(app, None)?,
                    &Item::separator(app)?,
                    &Item::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &Item::undo(app, None)?,
                    &Item::redo(app, None)?,
                    &Item::separator(app)?,
                    &Item::cut(app, None)?,
                    &Item::copy(app, None)?,
                    &Item::paste(app, None)?,
                    &Item::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[
                    &Item::minimize(app, None)?,
                    &Item::maximize(app, None)?,
                    &Item::fullscreen(app, None)?,
                ],
            )?,
        ],
    )
}
