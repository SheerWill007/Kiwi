//! Writes `openapi.json`. Run it after changing any endpoint or response type.

use std::{error::Error, fs};

fn main() -> Result<(), Box<dyn Error>> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/openapi.json");
    let json = rust_api::openapi().to_pretty_json()?;
    fs::write(path, json + "\n")?;

    Ok(())
}
