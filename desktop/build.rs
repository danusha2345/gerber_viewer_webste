use std::env;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn collect_files(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let entries = fs::read_dir(dir).expect("failed to read app/dist directory");
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect_files(root, &path, out);
        } else if path.is_file() {
            let rel = path
                .strip_prefix(root)
                .expect("strip prefix")
                .to_string_lossy()
                .replace('\\', "/");
            out.push((rel, path));
        }
    }
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let dist_dir = manifest_dir.join("..").join("app").join("dist");
    println!("cargo:rerun-if-changed={}", dist_dir.display());
    println!("cargo:rerun-if-changed=icon.ico");

    if !dist_dir.is_dir() {
        panic!("app/dist not found at {} — run `npm run build` in app/ first", dist_dir.display());
    }

    let mut files = Vec::new();
    collect_files(&dist_dir, &dist_dir, &mut files);
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let zip_path = out_dir.join("dist.zip");
    let zip_file = File::create(&zip_path).expect("failed to create dist.zip");
    let mut writer = ZipWriter::new(zip_file);

    let mut buf = Vec::new();
    for (rel, path) in files {
        println!("cargo:rerun-if-changed={}", path.display());
        let lower = rel.to_lowercase();
        let method = if lower.ends_with(".zip")
            || lower.ends_with(".png")
            || lower.ends_with(".jpg")
            || lower.ends_with(".jpeg")
            || lower.ends_with(".webp")
        {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        let opts = SimpleFileOptions::default().compression_method(method);
        writer.start_file(&rel, opts).expect("start_file failed");
        buf.clear();
        File::open(&path)
            .expect("open dist asset")
            .read_to_end(&mut buf)
            .expect("read dist asset");
        writer.write_all(&buf).expect("write dist asset");
    }
    writer.finish().expect("finish dist.zip");

    #[cfg(windows)]
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let icon = manifest_dir.join("icon.ico");
        if icon.is_file() {
            let mut res = winresource::WindowsResource::new();
            res.set_icon(icon.to_str().unwrap());
            res.set("ProductName", "Gerber Viewer");
            res.set("FileDescription", "Gerber/Excellon 2D/3D Viewer");
            res.set("LegalCopyright", "Gerber Viewer");
            res.set("OriginalFilename", "gerber-viewer.exe");
            res.compile().expect("winresource compile failed");
        }
    }
}
