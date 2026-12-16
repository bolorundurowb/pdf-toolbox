use std::fs::{self, File, OpenOptions};
use std::io::{self, Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageFormat, ImageReader, Limits};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const MAX_SOURCE_BYTES: usize = 20 * 1024 * 1024;
const MAX_SOURCE_EDGE: u32 = 8192;
const MAX_SOURCE_PIXELS: u64 = 24_000_000;
const MAX_SIGNATURE_EDGE: u32 = 1536;
const MAX_SIGNATURE_BYTES: usize = 10 * 1024 * 1024;
const PNG_DATA_PREFIX: &str = "data:image/png;base64,";
static LIBRARY_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureImage {
    data_url: String,
    width: u32,
    height: u32,
}

#[derive(Serialize, Deserialize)]
pub struct SavedSignature {
    id: String,
    name: String,
    #[serde(flatten)]
    image: SignatureImage,
}

fn read_limited(path: &Path, maximum: usize) -> Result<Vec<u8>, String> {
    if !fs::metadata(path).map_err(io_error)?.is_file() {
        return Err("Choose a regular image file.".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(io_error)?
        .take((maximum + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() > maximum {
        return Err("The signature file is too large.".into());
    }
    Ok(bytes)
}

fn decode_image(
    bytes: &[u8],
    format: ImageFormat,
    max_edge: u32,
    max_pixels: u64,
) -> Result<DynamicImage, String> {
    let reader = ImageReader::with_format(Cursor::new(bytes), format);
    let (width, height) = reader
        .into_dimensions()
        .map_err(|error| format!("Could not read the signature image: {error}"))?;
    if width == 0
        || height == 0
        || width > max_edge
        || height > max_edge
        || u64::from(width) * u64::from(height) > max_pixels
    {
        return Err("The signature image dimensions are too large or invalid.".into());
    }

    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(max_edge);
    limits.max_image_height = Some(max_edge);
    limits.max_alloc = Some(192 * 1024 * 1024);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|error| format!("Could not decode the signature image: {error}"))
}

pub(super) fn decode_signature_data_url(data_url: &str) -> Result<DynamicImage, String> {
    let encoded = data_url
        .strip_prefix(PNG_DATA_PREFIX)
        .ok_or("The signature must be a PNG image.")?;
    if encoded.len() > MAX_SIGNATURE_BYTES.div_ceil(3) * 4 {
        return Err("The signature image is too large.".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "The signature image data is invalid.")?;
    decode_image(
        &bytes,
        ImageFormat::Png,
        MAX_SIGNATURE_EDGE,
        u64::from(MAX_SIGNATURE_EDGE).pow(2),
    )
}

fn import_signature(path: &Path) -> Result<SignatureImage, String> {
    let bytes = read_limited(path, MAX_SOURCE_BYTES)?;
    let format = match image::guess_format(&bytes) {
        Ok(format @ (ImageFormat::Png | ImageFormat::Jpeg)) => format,
        _ => return Err("Choose a PNG or JPEG image.".into()),
    };
    let mut image = decode_image(&bytes, format, MAX_SOURCE_EDGE, MAX_SOURCE_PIXELS)?;
    if image.width() > MAX_SIGNATURE_EDGE || image.height() > MAX_SIGNATURE_EDGE {
        image = image.resize(
            MAX_SIGNATURE_EDGE,
            MAX_SIGNATURE_EDGE,
            image::imageops::FilterType::Lanczos3,
        );
    }
    let mut png = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(image.to_rgba8())
        .write_to(&mut png, ImageFormat::Png)
        .map_err(|error| format!("Could not prepare the signature image: {error}"))?;
    Ok(SignatureImage {
        data_url: format!("{PNG_DATA_PREFIX}{}", STANDARD.encode(png.into_inner())),
        width: image.width(),
        height: image.height(),
    })
}

fn io_error(error: io::Error) -> String {
    format!("Could not access the signature file: {error}")
}

fn library_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not find local app data: {error}"))?
        .join("signatures");
    fs::create_dir_all(&directory).map_err(io_error)?;
    Ok(directory)
}

fn signature_path(directory: &Path, id: &str) -> Result<PathBuf, String> {
    if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Invalid signature ID.".into());
    }
    Ok(directory.join(format!("{id}.json")))
}

fn validate_name(name: String) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err("Enter a signature name between 1 and 80 characters.".into());
    }
    Ok(name.to_owned())
}

fn read_signature(path: &Path) -> Result<SavedSignature, String> {
    let contents = read_limited(path, MAX_SIGNATURE_BYTES.div_ceil(3) * 4 + 4096)?;
    let signature: SavedSignature = serde_json::from_slice(&contents)
        .map_err(|error| format!("Could not read a saved signature: {error}"))?;
    if path.file_stem().and_then(|stem| stem.to_str()) != Some(&signature.id) {
        return Err("A saved signature has an invalid ID.".into());
    }
    Ok(signature)
}

fn write_signature(directory: &Path, signature: &SavedSignature) -> Result<(), String> {
    let target = signature_path(directory, &signature.id)?;
    let temporary = directory.join(format!("{}.tmp", signature.id));
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&temporary)
        .map_err(io_error)?;
    let result = serde_json::to_writer(&mut file, signature)
        .map_err(|error| format!("Could not write the signature: {error}"))
        .and_then(|()| {
            file.flush()
                .and_then(|()| file.sync_all())
                .map_err(io_error)
        });
    drop(file);
    let result = result.and_then(|()| fs::rename(&temporary, &target).map_err(io_error));
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

async fn run_library<T: Send + 'static>(
    app: AppHandle,
    action: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LIBRARY_LOCK
            .lock()
            .map_err(|_| "Could not open the signature library.")?;
        action(&library_path(&app)?)
    })
    .await
    .map_err(|error| format!("Could not access the signature library: {error}"))?
}

#[tauri::command]
pub async fn signature_import(path: String) -> Result<SignatureImage, String> {
    tauri::async_runtime::spawn_blocking(move || import_signature(Path::new(&path)))
        .await
        .map_err(|error| format!("Could not import the signature: {error}"))?
}

#[tauri::command]
pub async fn signatures_list(app: AppHandle) -> Result<Vec<SavedSignature>, String> {
    run_library(app, |directory| {
        let mut signatures = Vec::new();
        for entry in fs::read_dir(directory).map_err(io_error)? {
            let entry = entry.map_err(io_error)?;
            let path = entry.path();
            if entry.file_type().map_err(io_error)?.is_file()
                && path
                    .extension()
                    .is_some_and(|extension| extension == "json")
            {
                signatures.push(read_signature(&path)?);
            }
        }
        signatures.sort_by(|left, right| left.name.cmp(&right.name).then(left.id.cmp(&right.id)));
        Ok(signatures)
    })
    .await
}

#[tauri::command]
pub async fn signature_save(
    app: AppHandle,
    name: String,
    data_url: String,
) -> Result<SavedSignature, String> {
    run_library(app, move |directory| {
        let name = validate_name(name)?;
        let image = decode_signature_data_url(&data_url)?;
        let id = loop {
            let id = format!("{:032x}", rand::random::<u128>());
            if !signature_path(directory, &id)?
                .try_exists()
                .map_err(io_error)?
            {
                break id;
            }
        };
        let signature = SavedSignature {
            id,
            name,
            image: SignatureImage {
                data_url,
                width: image.width(),
                height: image.height(),
            },
        };
        write_signature(directory, &signature)?;
        Ok(signature)
    })
    .await
}

#[tauri::command]
pub async fn signature_rename(app: AppHandle, id: String, name: String) -> Result<(), String> {
    run_library(app, move |directory| {
        let mut signature = read_signature(&signature_path(directory, &id)?)?;
        signature.name = validate_name(name)?;
        write_signature(directory, &signature)
    })
    .await
}

#[tauri::command]
pub async fn signature_delete(app: AppHandle, id: String) -> Result<(), String> {
    run_library(app, move |directory| {
        fs::remove_file(signature_path(directory, &id)?).map_err(io_error)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    #[test]
    fn imported_png_preserves_alpha_through_the_library() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("signature.png");
        let source = RgbaImage::from_raw(2, 1, vec![0, 0, 0, 0, 10, 20, 30, 160]).unwrap();
        source.save(&path).unwrap();

        let mut signature = SavedSignature {
            id: "0123456789abcdef0123456789abcdef".into(),
            name: "Signature".into(),
            image: import_signature(&path).unwrap(),
        };
        write_signature(directory.path(), &signature).unwrap();
        signature.name = "Renamed signature".into();
        write_signature(directory.path(), &signature).unwrap();

        let saved =
            read_signature(&signature_path(directory.path(), &signature.id).unwrap()).unwrap();
        let image = decode_signature_data_url(&saved.image.data_url)
            .unwrap()
            .to_rgba8();
        assert_eq!(saved.name, signature.name);
        assert_eq!((saved.image.width, saved.image.height), (2, 1));
        assert_eq!(*image.get_pixel(0, 0), Rgba([0, 0, 0, 0]));
        assert_eq!(*image.get_pixel(1, 0), Rgba([10, 20, 30, 160]));
    }
}
