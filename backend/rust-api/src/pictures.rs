//! Draws a picture again.
//!
//! Whatever was in the file, afterwards there are only pixels: no code, no hidden data, and no trick for the program
//! that shows it. SVG is not a picture but a document that can contain code, so it does not get through here.

use std::io::Cursor;

use image::{
    DynamicImage, ExtendedColorType, ImageDecoder, ImageFormat, ImageReader, Limits,
    codecs::jpeg::JpegEncoder,
};

/// For a list, and for a page of its own.
pub const SMALL: u32 = 256;
pub const LARGE: u32 = 640;

/// A small file can claim to be huge.
const MAX_SIDE: u32 = 4096;
const MAX_MEMORY: u64 = 160_000_000;
const QUALITY: u8 = 85;
/// What shines through where a picture is transparent: the colour of a panel in Kiwi.
const BEHIND: [u8; 3] = [0x15, 0x19, 0x10];

/// Returns a JPEG whose longer side has at most this many pixels. `None` if this is no PNG or JPEG, or a strange one.
pub fn redraw(file: &[u8], most: u32) -> Option<Vec<u8>> {
    // Whoever sends a file can call it anything, so only its beginning counts.
    let format = match file {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => ImageFormat::Png,
        [0xff, 0xd8, 0xff, ..] => ImageFormat::Jpeg,
        _ => return None,
    };
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_MEMORY);
    let mut reader = ImageReader::with_format(Cursor::new(file), format);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    // Cameras turn a picture by a note in the file, and that note is about to go.
    let orientation = decoder.orientation().ok();
    let mut picture = DynamicImage::from_decoder(decoder).ok()?;
    if let Some(orientation) = orientation {
        picture.apply_orientation(orientation);
    }
    if picture.width() > most || picture.height() > most {
        picture = picture.thumbnail(most, most);
    }

    let picture = picture.into_rgba8();
    let pixels: Vec<u8> = picture
        .pixels()
        .flat_map(|pixel| {
            let [red, green, blue, opacity] = pixel.0;
            let mix = |front: u8, behind: u8| {
                let (front, behind, opacity) =
                    (u32::from(front), u32::from(behind), u32::from(opacity));
                u8::try_from((front * opacity + behind * (255 - opacity)) / 255).unwrap_or(u8::MAX)
            };
            [
                mix(red, BEHIND[0]),
                mix(green, BEHIND[1]),
                mix(blue, BEHIND[2]),
            ]
        })
        .collect();
    let mut drawn = Vec::new();
    JpegEncoder::new_with_quality(&mut drawn, QUALITY)
        .encode(
            &pixels,
            picture.width(),
            picture.height(),
            ExtendedColorType::Rgb8,
        )
        .ok()?;
    Some(drawn)
}

#[cfg(test)]
mod tests {
    use image::{Rgba, RgbaImage};

    use super::*;

    fn png(width: u32, height: u32, color: [u8; 4]) -> Vec<u8> {
        let mut file = Cursor::new(Vec::new());
        RgbaImage::from_pixel(width, height, Rgba(color))
            .write_to(&mut file, ImageFormat::Png)
            .unwrap();
        file.into_inner()
    }

    fn open(jpeg: &[u8]) -> DynamicImage {
        assert_eq!(image::guess_format(jpeg).unwrap(), ImageFormat::Jpeg);
        image::load_from_memory(jpeg).unwrap()
    }

    /// The colour in the middle, as far as a JPEG keeps it.
    fn color(jpeg: &[u8]) -> [u8; 3] {
        let picture = open(jpeg).into_rgb8();
        picture
            .get_pixel(picture.width() / 2, picture.height() / 2)
            .0
    }

    fn is_near(one: [u8; 3], other: [u8; 3]) -> bool {
        one.iter()
            .zip(other)
            .all(|(one, other)| one.abs_diff(other) <= 6)
    }

    #[test]
    fn makes_large_ones_smaller_and_leaves_small_ones() {
        let size = |width, height| {
            let picture = open(&redraw(&png(width, height, [200, 240, 60, 255]), SMALL).unwrap());
            (picture.width(), picture.height())
        };

        assert_eq!(size(1000, 500), (256, 128));
        assert_eq!(size(300, 1200), (64, 256));
        assert_eq!(size(24, 24), (24, 24));
        // Nothing disappears, however thin it is.
        assert_eq!(size(4000, 1), (256, 1));
    }

    #[test]
    fn keeps_the_colours_and_puts_something_behind_glass() {
        let green = redraw(&png(20, 20, [200, 240, 60, 255]), SMALL).unwrap();
        let nothing = redraw(&png(20, 20, [255, 255, 255, 0]), SMALL).unwrap();

        assert!(is_near(color(&green), [200, 240, 60]));
        assert!(is_near(color(&nothing), BEHIND));
        // A second time, now from a JPEG.
        assert!(is_near(
            color(&redraw(&green, SMALL).unwrap()),
            [200, 240, 60]
        ));
    }

    /// A JPEG with a note from the camera: turn this to the right before you show it.
    fn photo() -> Vec<u8> {
        let mut file = redraw(&png(40, 20, [200, 240, 60, 255]), SMALL).unwrap();
        // One entry with the number 0x0112, a small number, and the value 6.
        let note = b"Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
        let length = u16::try_from(note.len() + 2).unwrap().to_be_bytes();
        file.splice(2..2, [&[0xff, 0xe1], &length[..], note].concat());
        file
    }

    #[test]
    fn turns_a_photo_the_right_way_up_and_drops_the_rest_of_the_note() {
        let drawn = redraw(&photo(), SMALL).unwrap();

        let picture = open(&drawn);
        assert_eq!((picture.width(), picture.height()), (20, 40));
        assert!(!drawn.windows(4).any(|window| window == b"Exif"));
    }

    #[test]
    fn keeps_nothing_but_pixels() {
        let mut file = png(20, 20, [1, 2, 3, 255]);
        file.extend_from_slice(b"<script>alert(1)</script>");

        let drawn = redraw(&file, SMALL).unwrap();

        let has = |part: &[u8]| drawn.windows(part.len()).any(|window| window == part);
        assert!(!has(b"script"));
        assert!(!has(b"Exif"));
    }

    #[test]
    fn refuses_everything_else() {
        assert!(redraw(&png(MAX_SIDE, 1, [1, 2, 3, 255]), SMALL).is_some());
        let picture = png(20, 20, [1, 2, 3, 255]);
        let mut bomb = png(20, 20, [1, 2, 3, 255]);
        // Claims to have 60,000 by 60,000 pixels, with a checksum that fits.
        bomb[16..24].copy_from_slice(&[0, 0, 0xea, 0x60, 0, 0, 0xea, 0x60]);
        let checksum = checksum(&bomb[12..29]);
        bomb[29..33].copy_from_slice(&checksum.to_be_bytes());
        for (name, file) in [
            ("nothing", &b""[..]),
            (
                "a drawing with code",
                b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>",
            ),
            ("a page", b"<!doctype html><script>alert(1)</script>"),
            (
                "a GIF",
                b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9",
            ),
            ("a WebP", b"RIFF\x1a\x00\x00\x00WEBPVP8L"),
            ("half a picture", &picture[..picture.len() / 2]),
            ("only the beginning", &picture[..8]),
            ("a JPEG without contents", b"\xff\xd8\xff\xe0"),
            ("far too many pixels", &bomb),
            (
                "a side that is too long",
                &png(MAX_SIDE + 1, 1, [1, 2, 3, 255]),
            ),
        ] {
            assert!(redraw(file, SMALL).is_none(), "{name}");
        }
    }

    /// The checksum of PNG.
    fn checksum(bytes: &[u8]) -> u32 {
        !bytes.iter().fold(u32::MAX, |sum, byte| {
            (0..8).fold(sum ^ u32::from(*byte), |sum, _| {
                if sum & 1 == 1 {
                    (sum >> 1) ^ 0xedb8_8320
                } else {
                    sum >> 1
                }
            })
        })
    }
}
