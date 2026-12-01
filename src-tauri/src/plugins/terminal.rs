use parking_lot::Mutex;
use portable_pty::{native_pty_system, CommandBuilder, PtyPair, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use tauri::{AppHandle, Emitter, State};

pub struct TerminalInstance {
    pty_pair: PtyPair,
    writer: Box<dyn Write + Send>,
    /// Signal reader thread to stop when terminal is killed.
    shutdown: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct TerminalState {
    terminals: Mutex<HashMap<String, Arc<Mutex<TerminalInstance>>>>,
}

#[tauri::command]
pub async fn terminal_spawn(
    app: AppHandle,
    state: State<'_, TerminalState>,
    id: String,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    // Kill any existing terminal with the same ID first
    {
        let mut terminals = state.terminals.lock();
        if let Some(old) = terminals.remove(&id) {
            old.lock().shutdown.store(true, Ordering::Relaxed);
        }
    }

    let pty_system = native_pty_system();

    let pty_pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());

    let mut cmd = CommandBuilder::new(&shell);
    cmd.arg("-l");

    if let Some(dir) = cwd {
        let expanded = expand_home(&dir);
        cmd.cwd(&expanded);
    }

    let mut child = pty_pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn shell: {}", e))?;

    let writer = pty_pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to get PTY writer: {}", e))?;

    let mut reader = pty_pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to get PTY reader: {}", e))?;

    let shutdown = Arc::new(AtomicBool::new(false));

    let terminal = Arc::new(Mutex::new(TerminalInstance {
        pty_pair,
        writer,
        shutdown: shutdown.clone(),
    }));

    state.terminals.lock().insert(id.clone(), terminal);

    // Reader thread — stops when shutdown flag is set or EOF
    let app_clone = app.clone();
    let id_clone = id.clone();
    let shutdown_clone = shutdown.clone();
    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            if shutdown_clone.load(Ordering::Relaxed) {
                break;
            }
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if shutdown_clone.load(Ordering::Relaxed) {
                        break;
                    }
                    let data = String::from_utf8_lossy(&buf[..n]).to_string();
                    let _ = app_clone.emit(&format!("terminal-output-{}", id_clone), data);
                }
                Err(_) => break,
            }
        }
        if !shutdown_clone.load(Ordering::Relaxed) {
            let _ = app_clone.emit(&format!("terminal-exit-{}", id_clone), ());
        }
    });

    // Child wait thread
    let app_clone = app.clone();
    let id_clone = id.clone();
    thread::spawn(move || {
        let _ = child.wait();
        if !shutdown.load(Ordering::Relaxed) {
            let _ = app_clone.emit(&format!("terminal-exit-{}", id_clone), ());
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn terminal_write(
    state: State<'_, TerminalState>,
    id: String,
    data: String,
) -> Result<(), String> {
    let terminals = state.terminals.lock();
    let terminal = terminals
        .get(&id)
        .ok_or_else(|| "Terminal not found".to_string())?;

    let mut term = terminal.lock();
    term.writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("Failed to write to PTY: {}", e))?;
    term.writer
        .flush()
        .map_err(|e| format!("Failed to flush PTY: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, TerminalState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let terminals = state.terminals.lock();
    let terminal = terminals
        .get(&id)
        .ok_or_else(|| "Terminal not found".to_string())?;

    let term = terminal.lock();
    term.pty_pair
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to resize PTY: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn terminal_kill(state: State<'_, TerminalState>, id: String) -> Result<(), String> {
    let mut terminals = state.terminals.lock();
    if let Some(term) = terminals.remove(&id) {
        // Signal threads to stop — reader will break on next iteration
        term.lock().shutdown.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Expand ~ to $HOME in a directory path.
pub fn expand_home(dir: &str) -> String {
    if dir.starts_with("~/") {
        if let Some(home) = std::env::var_os("HOME") {
            return format!("{}{}", home.to_string_lossy(), &dir[1..]);
        }
    } else if dir == "~" {
        return std::env::var("HOME").unwrap_or_else(|_| dir.to_string());
    }
    dir.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_terminal_state_default() {
        let state = TerminalState::default();
        assert!(state.terminals.lock().is_empty());
    }

    #[test]
    fn test_expand_home_tilde_prefix() {
        let expanded = expand_home("~/projects");
        if std::env::var("HOME").is_ok() {
            assert!(!expanded.starts_with('~'));
            assert!(expanded.ends_with("/projects"));
        }
    }

    #[test]
    fn test_expand_home_absolute_path() {
        let expanded = expand_home("/usr/local/bin");
        assert_eq!(expanded, "/usr/local/bin");
    }
}
