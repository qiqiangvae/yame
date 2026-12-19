// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if yame_lib::cli::is_cli_invocation() {
        yame_lib::cli::run_cli();
        return;
    }
    yame_lib::run();
}