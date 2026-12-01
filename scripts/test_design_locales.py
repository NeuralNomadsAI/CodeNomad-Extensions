"""Verify the Rune Design panel's localized refresh and image count copy."""
from pathlib import Path
import re
import unittest


class DesignLocales(unittest.TestCase):
    def test_refresh_and_image_count_in_every_locale(self):
        source = (Path(__file__).parents[1] / "rune/design/locales.luau").read_text(
            encoding="utf-8"
        )
        entries = re.split(r'^\t\["([^"]+)"\] = \{\n', source, flags=re.MULTILINE)
        locales = {
            locale: dict(re.findall(r'^\t\t\["([^"]+)"\] = "(.*)",$', block, re.MULTILINE))
            for locale, block in zip(entries[1::2], entries[2::2], strict=True)
        }
        expected = {
            "en": ("Refresh", "1 image", "2 images"),
            "fr": ("Actualiser", "1 image", "2 images"),
            "de": ("Aktualisieren", "1 Bild", "2 Bilder"),
            "es": ("Actualizar", "1 imagen", "2 imágenes"),
            "he": ("רענון", "1 תמונה", "2 תמונות"),
            "ja": ("更新", "画像1枚", "画像2枚"),
            "ne": ("रिफ्रेस", "1 छवि", "2 छविहरू"),
            "ru": ("Обновить", "1 изображение", "изображений: 2"),
            "tr": ("Yenile", "1 görsel", "2 görsel"),
            "zh": ("刷新", "1 张图像", "2 张图像"),
        }
        self.assertEqual(locales.keys(), expected.keys())
        for locale, (refresh, one, other) in expected.items():
            with self.subTest(locale=locale):
                copy = locales[locale]
                self.assertEqual(copy["refresh"], refresh)
                self.assertEqual(copy["imageCount.one"].format(count=1), one)
                self.assertEqual(copy["imageCount.other"].format(count=2), other)
                self.assertIn("{images}", copy["found"])


if __name__ == "__main__":
    unittest.main()
