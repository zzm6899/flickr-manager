"""Builds the browser, Windows and macOS app icons from icon.svg.

Run from the repository root after changing icon.svg:
    python3 packaging/make-icons.py
Needs rsvg-convert (librsvg) and Pillow. The results are committed, so builds don't need either.
"""
import io
import subprocess
from pathlib import Path

from PIL import Image

root = Path(__file__).resolve().parent.parent
svg = root / 'icon.svg'


def render(size):
    png = subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), str(svg)], check=True, capture_output=True).stdout
    return Image.open(io.BytesIO(png)).convert('RGBA')


# Browser and home screen icons.
for size in [192, 512]:
    render(size).save(root / f'icon-{size}.png', optimize=True)

# Windows: every size the shell and the notification area ask for, as plain bitmaps (read everywhere).
ico_sizes = [16, 20, 24, 32, 40, 48, 64, 256]
ico = [render(size) for size in ico_sizes]
ico[-1].save(root / 'packaging' / 'windows' / 'flickr-manager.ico', format='ICO',
             sizes=[(s, s) for s in ico_sizes], append_images=ico[:-1], bitmap_format='bmp')

# macOS: 16 to 1024 points, including the @2x sizes.
icns = render(1024)
icns.save(root / 'packaging' / 'mac' / 'AppIcon.icns', format='ICNS',
          append_images=[render(size) for size in [16, 32, 64, 128, 256, 512]])
print('Wrote icon-192.png, icon-512.png, packaging/windows/flickr-manager.ico and packaging/mac/AppIcon.icns')
