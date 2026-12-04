mod ollama;

use ollama::{check_ollama_status, open_ollama_download, pull_model, recognize_image};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        // Официальный плагин: открытие только https://ollama.com/download.
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            check_ollama_status,
            pull_model,
            recognize_image,
            open_ollama_download
        ])
        .run(tauri::generate_context!());

    if let Err(error) = result {
        eprintln!("Local OCR failed to start: {error}");
        std::process::exit(1);
    }
}
