//! Saves a completed form with page placements painted into its content streams.

use std::collections::BTreeMap;
use std::io::{Cursor, Write};
use std::path::Path;

use image::{ImageFormat, ImageReader, Limits};
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Placement {
    pub page: u32,
    pub transform: [f32; 6],
    pub png: Vec<u8>,
}

pub fn has_pdf_signatures(path: &Path) -> Result<bool, String> {
    let doc = Document::load(path).map_err(|e| format!("Couldn't open the PDF: {e}"))?;
    Ok(has_signatures(&doc))
}

fn has_signatures(doc: &Document) -> bool {
    fn includes_signature(object: &Object) -> bool {
        match object {
            Object::Dictionary(dict) => {
                (dict.has(b"ByteRange") && dict.has(b"Contents"))
                    || dict.iter().any(|(_, value)| includes_signature(value))
            }
            Object::Array(array) => array.iter().any(includes_signature),
            _ => false,
        }
    }
    doc.objects.values().any(includes_signature)
}

pub fn save(
    source_path: &Path,
    output_path: &Path,
    edited_pdf: Option<Vec<u8>>,
    placements: Vec<Placement>,
    allow_invalidating_signatures: bool,
) -> Result<(), String> {
    let source_path = source_path
        .canonicalize()
        .map_err(|e| format!("Couldn't find the original PDF: {e}"))?;
    if output_path
        .canonicalize()
        .is_ok_and(|path| path == source_path)
    {
        return Err("Choose a different filename to keep the original PDF.".into());
    }

    let mut doc =
        Document::load(&source_path).map_err(|e| format!("Couldn't open the PDF: {e}"))?;
    if doc.is_encrypted() {
        return Err("Unlock the PDF before using Fill & Sign.".into());
    }
    if has_signatures(&doc) && !allow_invalidating_signatures {
        return Err(
            "Saving changes can invalidate existing digital signatures. Confirm to save a copy."
                .into(),
        );
    }
    if let Some(bytes) = &edited_pdf {
        doc = Document::load_mem(bytes)
            .map_err(|e| format!("Couldn't read the completed form: {e}"))?;
    }

    let parent = output_path.parent().ok_or("Choose an output folder.")?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("Couldn't create the PDF copy: {e}"))?;
    if placements.is_empty() {
        match edited_pdf {
            Some(bytes) => temp.write_all(&bytes),
            None => std::fs::File::open(source_path)
                .and_then(|mut source| std::io::copy(&mut source, &mut temp).map(|_| ())),
        }
        .map_err(|e| format!("Couldn't write the PDF copy: {e}"))?;
    } else {
        add_placements(&mut doc, placements)?;
        doc.save_to(&mut temp)
            .map_err(|e| format!("Couldn't write the PDF copy: {e}"))?;
    }
    temp.persist(output_path)
        .map_err(|e| format!("Couldn't save the PDF copy: {e}"))?;
    Ok(())
}

fn add_placements(doc: &mut Document, placements: Vec<Placement>) -> Result<(), String> {
    let pages = doc.get_pages();
    let mut placements_by_page = BTreeMap::<u32, Vec<Placement>>::new();
    for placement in placements {
        placements_by_page
            .entry(placement.page)
            .or_default()
            .push(placement);
    }
    if doc.version.as_str() < "1.4" {
        doc.version = "1.4".into();
    }
    for (number, page_placements) in placements_by_page {
        let page_id = *pages
            .get(&number)
            .ok_or_else(|| format!("Page {number} was not found."))?;
        add_page_placements(doc, page_id, page_placements)
            .map_err(|e| format!("Couldn't add placements on page {number}: {e}"))?;
    }
    Ok(())
}

fn add_page_placements(
    doc: &mut Document,
    page_id: ObjectId,
    placements: Vec<Placement>,
) -> Result<(), Box<dyn std::error::Error>> {
    let page = doc.get_dictionary(page_id)?;
    let mut resources = inherited_resources(doc, page)?;
    let mut xobjects = if resources.has(b"XObject") {
        resources.get_deref(b"XObject", doc)?.as_dict()?.clone()
    } else {
        Dictionary::new()
    };
    let original_contents = doc.get_page_contents(page_id);
    let mut operations = Vec::new();
    let mut name_index = 0;
    for placement in placements {
        let [a, b, c, d, _, _] = placement.transform;
        if !placement.transform.iter().all(|value| value.is_finite())
            || (a * d - b * c).abs() < f32::EPSILON
        {
            return Err("Invalid placement coordinates.".into());
        }
        let name = loop {
            name_index += 1;
            let name = format!("FillAndSign{name_index}").into_bytes();
            if !xobjects.has(&name) {
                break name;
            }
        };
        xobjects.set(
            name.clone(),
            Object::Reference(image_xobject(doc, &placement.png)?),
        );
        operations.extend([
            Operation::new("q", vec![]),
            Operation::new(
                "cm",
                placement.transform.into_iter().map(Object::Real).collect(),
            ),
            Operation::new("Do", vec![Object::Name(name)]),
            Operation::new("Q", vec![]),
        ]);
    }

    resources.set("XObject", xobjects);
    let mut contents = Vec::new();
    if !original_contents.is_empty() {
        // All streams share a graphics state. Restore the initial page state before painting.
        contents.push(Object::Reference(
            doc.add_object(Stream::new(Dictionary::new(), b"q\n".to_vec())),
        ));
        contents.extend(original_contents.into_iter().map(Object::Reference));
        operations.insert(0, Operation::new("Q", vec![]));
    }
    let bytes = Content { operations }.encode()?;
    contents.push(Object::Reference(
        doc.add_object(Stream::new(Dictionary::new(), bytes)),
    ));
    let page = doc.get_dictionary_mut(page_id)?;
    page.set("Resources", resources);
    page.set("Contents", contents);
    Ok(())
}

fn inherited_resources<'a>(
    doc: &'a Document,
    mut node: &'a Dictionary,
) -> lopdf::Result<Dictionary> {
    let mut visited = std::collections::HashSet::new();
    loop {
        if node.has(b"Resources") {
            return Ok(node.get_deref(b"Resources", doc)?.as_dict()?.clone());
        }
        let Ok(parent) = node.get(b"Parent") else {
            return Ok(Dictionary::new());
        };
        let parent = parent.as_reference()?;
        if !visited.insert(parent) {
            return Err(lopdf::Error::ReferenceCycle(parent));
        }
        node = doc.get_dictionary(parent)?;
    }
}

fn image_xobject(doc: &mut Document, png: &[u8]) -> Result<ObjectId, Box<dyn std::error::Error>> {
    let mut reader = ImageReader::with_format(Cursor::new(png), ImageFormat::Png);
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode()?.into_rgba8();
    let (width, height) = image.dimensions();
    let mut rgb = Vec::with_capacity(image.as_raw().len() / 4 * 3);
    let mut alpha = Vec::with_capacity(image.as_raw().len() / 4);
    for pixel in image.pixels() {
        rgb.extend_from_slice(&pixel.0[..3]);
        alpha.push(pixel.0[3]);
    }
    let metadata = |color_space: &str| {
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => i64::from(width),
            "Height" => i64::from(height),
            "ColorSpace" => Object::Name(color_space.as_bytes().to_vec()),
            "BitsPerComponent" => 8,
        }
    };
    let mut dict = metadata("DeviceRGB");
    if alpha.iter().any(|value| *value != u8::MAX) {
        let mut mask = Stream::new(metadata("DeviceGray"), alpha);
        mask.compress()?;
        dict.set("SMask", Object::Reference(doc.add_object(mask)));
    }
    let mut stream = Stream::new(dict, rgb);
    stream.compress()?;
    Ok(doc.add_object(stream))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_pdf() -> Document {
        let mut doc = Document::with_version("1.4");
        let pages = doc.new_object_id();
        let contents = doc.add_object(Stream::new(Dictionary::new(), b"2 0 0 2 10 10 cm".to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages,
            "Contents" => contents,
        });
        doc.set_object(
            pages,
            dictionary! {
                "Type" => "Pages",
                "Kids" => vec![Object::Reference(page)],
                "Count" => 1,
                "MediaBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
                "Resources" => dictionary! { "ProcSet" => vec![Object::Name(b"PDF".to_vec())] },
            },
        );
        let root = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
        doc.trailer.set("Root", root);
        doc
    }

    #[test]
    fn embeds_a_transparent_rotated_placement_and_preserves_page_contents() {
        let mut doc = sample_pdf();
        let page = doc.get_pages()[&1];
        let mut png = Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(2, 1, image::Rgba([8, 20, 60, 100]))
            .write_to(&mut png, ImageFormat::Png)
            .unwrap();
        add_placements(
            &mut doc,
            vec![Placement {
                page: 1,
                transform: [0.0, 10.0, -20.0, 0.0, 30.0, 40.0],
                png: png.into_inner(),
            }],
        )
        .unwrap();

        let mut output = Vec::new();
        doc.save_to(&mut output).unwrap();
        let copy = Document::load_mem(&output).unwrap();
        let operations = Content::decode(&copy.get_page_content(page))
            .unwrap()
            .operations;
        let operators: Vec<_> = operations.iter().map(|op| op.operator.as_str()).collect();
        assert_eq!(operators, ["q", "cm", "Q", "q", "cm", "Do", "Q"]);
        assert_eq!(operations[4].operands[2].as_float().unwrap(), -20.0);
        let resources = copy
            .get_dictionary(page)
            .unwrap()
            .get(b"Resources")
            .unwrap()
            .as_dict()
            .unwrap();
        assert!(resources.has(b"ProcSet"));
        let xobjects = resources.get(b"XObject").unwrap().as_dict().unwrap();
        let image = xobjects
            .get_deref(b"FillAndSign1", &copy)
            .unwrap()
            .as_stream()
            .unwrap();
        assert!(image.dict.has(b"SMask"));
    }

    #[test]
    fn requires_confirmation_for_signed_source_and_rejects_overwriting_it() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("original.pdf");
        let output = temp.path().join("copy.pdf");
        let mut doc = sample_pdf();
        let signature = doc.add_object(dictionary! {
            "Type" => "Sig",
            "ByteRange" => vec![0.into(), 100.into(), 200.into(), 100.into()],
            "Contents" => Object::string_literal("signature"),
        });
        let catalog = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        doc.get_dictionary_mut(catalog)
            .unwrap()
            .set("Perms", dictionary! { "DocMDP" => signature });
        doc.save(&source).unwrap();

        assert!(has_pdf_signatures(&source).unwrap());
        assert!(save(&source, &output, None, vec![], false).is_err());
        assert!(!output.exists());
        assert!(save(&source, &source, None, vec![], true).is_err());
        assert!(save(&source, &output, None, vec![], true).is_ok());
        assert_eq!(
            std::fs::read(source).unwrap(),
            std::fs::read(output).unwrap()
        );
    }
}
