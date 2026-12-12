//! On-demand reading material for the chief. These files are not registered as
//! global Pi skills, hooks or executables. No installer runs on the user's PC.
use crate::native::process::host_path;
use flate2::read::GzDecoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;

const CATALOG: &str = include_str!("../resources/partner-packs/catalog.json");
static EXTRACTION: Mutex<()> = Mutex::new(());

#[derive(Deserialize)]
struct Pack {
    sha256: String,
    skills: BTreeMap<String, String>,
}

fn bundled(id: &str) -> io::Result<&'static [u8]> {
    match id {
        "matt" => Ok(include_bytes!("../resources/partner-packs/matt.tar.gz")),
        "garry" => Ok(include_bytes!("../resources/partner-packs/garry.tar.gz")),
        "jesse" => Ok(include_bytes!("../resources/partner-packs/jesse.tar.gz")),
        "pawel" => Ok(include_bytes!("../resources/partner-packs/pawel.tar.gz")),
        "baoyu" => Ok(include_bytes!("../resources/partner-packs/baoyu.tar.gz")),
        _ => Err(io::Error::other("Unknown partner pack")),
    }
}

fn ensure_file(root: &Path, relative: &Path, bytes: &[u8]) -> io::Result<()> {
    if !relative
        .components()
        .all(|p| matches!(p, Component::Normal(_)))
    {
        return Err(io::Error::other("Invalid partner file path"));
    }
    let path = root.join(relative);
    let parent = path.parent().ok_or_else(|| io::Error::other("No parent"))?;
    let mut dir = root.to_owned();
    for component in parent.strip_prefix(root).unwrap().components() {
        dir.push(component);
        if !dir.exists() {
            fs::create_dir(&dir)?;
        }
        if dir.canonicalize()? != dir {
            return Err(io::Error::other("Unexpected partner directory link"));
        }
    }
    if path.exists() {
        if path.canonicalize()? != path
            || !path.is_file()
            || path.metadata()?.len() != bytes.len() as u64
            || fs::read(&path)? != bytes
        {
            return Err(io::Error::other(
                "Partner reference cache has been modified",
            ));
        }
    } else {
        fs::File::create_new(&path)?.write_all(bytes)?;
    }
    Ok(())
}

fn materialize(cache: &Path, id: &str) -> io::Result<PathBuf> {
    let raw = bundled(id)?;
    let catalog: BTreeMap<String, Pack> = serde_json::from_str(CATALOG)?;
    let pack = catalog
        .get(id)
        .ok_or_else(|| io::Error::other("Missing partner manifest"))?;
    let digest = format!("{:x}", Sha256::digest(raw));
    if digest != pack.sha256 {
        return Err(io::Error::other("Partner pack checksum mismatch"));
    }
    let _lock = EXTRACTION
        .lock()
        .map_err(|_| io::Error::other("Partner cache busy"))?;
    fs::create_dir_all(cache)?;
    let cache = cache.canonicalize()?;
    let folder = PathBuf::from(format!("guides-{id}-{}", &digest[..16]));
    let mut archive = tar::Archive::new(GzDecoder::new(raw));
    for file in archive.entries()? {
        let mut file = file?;
        if !file.header().entry_type().is_file() {
            return Err(io::Error::other("Expected a regular guide file"));
        }
        let relative = file.path()?.into_owned();
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        ensure_file(&cache, &folder.join(relative), &bytes)?;
    }
    let mut index = String::from("# Skills\n\n");
    for (name, path) in &pack.skills {
        index.push_str(&format!("- [{name}]({path})\n"));
    }
    let entry = folder.join("SKILLS.md");
    ensure_file(&cache, &entry, index.as_bytes())?;
    Ok(cache.join(entry))
}

#[tauri::command]
pub async fn resolve_partner_pack(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    id: String,
) -> Result<String, String> {
    if webview.label() != "main" {
        return Err("仅主窗口可以读取搭档技能".into());
    }
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        materialize(&cache, &id)
            .map(|p| host_path(&p))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_partner_index_resolves_locally_and_refuses_modified_content() {
        let cache = std::env::temp_dir().join(format!("rocketx-{}", uuid::Uuid::new_v4()));
        assert!(materialize(&cache, "../matt").is_err());
        let catalog: BTreeMap<String, Pack> = serde_json::from_str(CATALOG).unwrap();
        for (id, pack) in catalog {
            let path = materialize(&cache, &id).unwrap();
            assert_eq!(path, materialize(&cache, &id).unwrap());
            let root = path.parent().unwrap();
            assert!(root.join("LICENSE").is_file());
            for file in pack.skills.values() {
                assert!(root.join(file).is_file(), "{id} missing {file}");
            }
            fs::write(&path, "tampered").unwrap();
            assert!(materialize(&cache, &id).is_err());
        }
        fs::remove_dir_all(cache).unwrap();
    }
}
