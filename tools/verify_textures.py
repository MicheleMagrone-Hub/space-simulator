"""Verify downloaded textures are real images; convert the specular TIF to JPG.

Usage: python -I tools/verify_textures.py <textures_dir>
"""
import os
import sys

from PIL import Image

Image.MAX_IMAGE_PIXELS = None  # 8k textures exceed the default bomb limit


def main():
    d = sys.argv[1]
    ok = True
    for name in sorted(os.listdir(d)):
        if not name.lower().endswith((".jpg", ".png", ".tif")):
            continue
        p = os.path.join(d, name)
        size = os.path.getsize(p)
        try:
            with Image.open(p) as im:
                im.verify()
            with Image.open(p) as im:
                print(f"{name}\t{im.format}\t{im.mode}\t{im.width}x{im.height}\t{size}")
        except Exception as e:  # noqa: BLE001
            ok = False
            with open(p, "rb") as f:
                head = f.read(80)
            print(f"{name}\tNOT AN IMAGE ({e})\t{size}\thead={head!r}")

    tif = os.path.join(d, "2k_earth_specular_map.tif")
    if os.path.exists(tif):
        with Image.open(tif) as im:
            im.load()
            if im.mode not in ("L", "RGB"):
                im = im.convert("L" if im.mode in ("I;16", "I", "F", "1", "LA") else "RGB")
            out = os.path.join(d, "2k_earth_specular_map.jpg")
            im.save(out, "JPEG", quality=90)
        with Image.open(out) as im2:
            print(f"converted -> 2k_earth_specular_map.jpg\t{im2.mode}\t{im2.width}x{im2.height}\t{os.path.getsize(out)}")
        os.remove(tif)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
