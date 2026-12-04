import io
import unittest

from PIL import Image

from agent.desktop.image_normalization import normalized_image


def encode(image, image_format, **options):
    with io.BytesIO() as output:
        image.save(output, format=image_format, **options)
        return output.getvalue()


class ImageNormalizationTests(unittest.TestCase):
    def test_progressive_jpeg_with_exif_and_trailing_bytes_is_oriented(self):
        with Image.new("RGB", (40, 20), "blue") as image:
            image.paste("red", (0, 0, 20, 20))
            exif = image.getexif()
            exif[274] = 6
            jpeg = encode(image, "JPEG", progressive=True, exif=exif)
        source, result = normalized_image(jpeg + b"trailing metadata")
        with result:
            self.assertEqual(source, {"width": 40, "height": 20})
            self.assertEqual(result.size, (20, 40))
            red = result.getpixel((10, 5))
            blue = result.getpixel((10, 35))
            self.assertGreater(red[0], 240)
            self.assertGreater(blue[2], 240)
            self.assertFalse(result.getexif())
        with self.assertRaisesRegex(ValueError, "DAMAGED"):
            normalized_image(jpeg[:-8])

    def test_static_webp_keeps_alpha_and_bmp_decodes(self):
        with Image.new("RGBA", (26, 14), (10, 100, 200, 105)) as image:
            _, webp = normalized_image(encode(image, "WEBP", lossless=True))
        with webp:
            self.assertEqual(webp.getpixel((8, 8)), (10, 100, 200, 105))
        with Image.new("RGB", (17, 29), (34, 80, 140)) as image:
            _, bitmap = normalized_image(encode(image, "BMP"))
        with bitmap:
            self.assertEqual(bitmap.size, (17, 29))
            self.assertEqual(bitmap.getpixel((8, 8)), (34, 80, 140))

    def test_animated_webp_and_mislabeled_documents_are_rejected(self):
        with Image.new("RGB", (15, 20), "blue") as first, Image.new("RGB", (15, 20), "red") as second:
            content = encode(first, "WEBP", save_all=True, append_images=[second], duration=15)
        with self.assertRaisesRegex(ValueError, "ANIMATED"):
            normalized_image(content)
        with self.assertRaisesRegex(ValueError, "FORMAT"):
            normalized_image(b"%PDF-1.5")

    def test_oversize_webp_canvas_is_rejected_before_pixel_decode(self):
        canvas = bytes(4) + (12_000 - 1).to_bytes(3, "little") * 2
        extended = b"WEBPVP8X" + len(canvas).to_bytes(4, "little") + canvas
        payload = b"RIFF" + len(extended).to_bytes(4, "little") + extended
        with self.assertRaisesRegex(ValueError, "PIXELS"):
            normalized_image(payload)
