//! Packs the Linux side of Yama (installer, guest builder, server helpers, web client) into
//! payload.tgz, which the app embeds and copies to the server.
use std::path::Path;

fn main() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize().unwrap();
    let out = Path::new(&std::env::var("OUT_DIR").unwrap()).join("payload.tgz");
    let f = std::fs::File::create(&out).unwrap();
    let gz = flate2::write::GzEncoder::new(f, flate2::Compression::best());
    let mut tar = tar::Builder::new(gz);
    tar.mode(tar::HeaderMode::Deterministic);
    tar.follow_symlinks(false);
    for item in ["install.sh", "README.md", "ansible", "guest", "server", "docs", "config/yama.example.yml"] {
        let p = repo.join(item);
        println!("cargo:rerun-if-changed={}", p.display());
        if p.is_dir() { tar.append_dir_all(item, &p).unwrap(); } else { tar.append_path_with_name(&p, item).unwrap(); }
    }
    let dist = repo.join("client/dist");
    println!("cargo:rerun-if-changed={}", dist.display());
    if dist.join("index.html").exists() {
        tar.append_dir_all("client/dist", &dist).unwrap();
    } else if std::env::var("PROFILE").as_deref() == Ok("release") && std::env::var("YAMA_ALLOW_NO_CLIENT").is_err() {
        panic!("client/dist is missing: run `npm ci && npm run build` in client/ first");
    } else {
        println!("cargo:warning=client/dist missing; the payload has no web UI");
    }
    tar.into_inner().unwrap().finish().unwrap();
    tauri_build::build()
}
