//! Builds this crate again when a migration is added, because the migrations are part of the programs.

fn main() {
    println!("cargo::rerun-if-changed=../../database/migrations");
}
