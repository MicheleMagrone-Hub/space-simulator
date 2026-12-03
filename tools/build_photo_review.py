"""Prepare the photo review page: a small preview of every downloaded nebula and
galaxy photograph, plus one list describing them all.

Usage: python -I tools/build_photo_review.py

Reads data-raw/nebulae and data-raw/galaxies (catalogues, texture manifests and
the downloaded originals) and writes data-raw/review/previews/<kind>/<id>.jpg
and data-raw/review/catalog.json. The page itself is photo-review.html in the
project root; open it through the dev server (http://localhost:5173/photo-review.html).
It is a working tool, not part of the published game.
"""
import io
import json
import os

from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data-raw', 'review')
PREVIEW = 1600  # longest side of a preview, pixels


def find(folders, name):
    for folder in folders:
        if os.path.isdir(folder):
            for f in os.listdir(folder):
                if os.path.splitext(f)[0] == name and not f.endswith('.part'):
                    return os.path.join(folder, f)
    return None


def preview(src, dst):
    """Reduced copy of an original; returns the original's (width, height)."""
    with Image.open(src) as im:
        size = im.size
        if not os.path.exists(dst) or os.path.getmtime(dst) < os.path.getmtime(src):
            im.draft('RGB', (PREVIEW, PREVIEW))
            im = im.convert('RGB')
            im.thumbnail((PREVIEW, PREVIEW), Image.LANCZOS)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            im.save(dst, quality=85)
    return size


items = []
for kind, key in (('nebulae', 'nebulae'), ('galaxies', 'galaxies')):
    base = os.path.join(ROOT, 'data-raw', kind)
    data = json.load(io.open(os.path.join(base, kind + '.json'), encoding='utf-8'))
    manifest_path = os.path.join(base, 'photos.json')  # written by build_photo_textures.py
    manifest = json.load(io.open(manifest_path, encoding='utf-8')) if os.path.exists(manifest_path) else {}
    entries = list(data[key])
    if kind == 'galaxies' and data.get('milkyWay'):
        mw = data['milkyWay']['image']
        entries.append({'id': 'milky-way', 'name': 'Milky Way (seen from outside)', 'type': 'artist\'s map, not a photograph',
                        'distanceLy': data['milkyWay']['galacticCentre']['distanceLy'], 'catalog': [], 'image': mw,
                        '_path': os.path.join(base, 'milkyway', 'milky-way.jpg')})
    for e in entries:
        src = e.get('_path') or find([os.path.join(base, 'images_hi'), os.path.join(base, 'images')], e['id'])
        if not src or not os.path.exists(src):
            print('no photograph on disk for', e['id'])
            continue
        rel = 'previews/%s/%s.jpg' % (kind, e['id'])
        w, h = preview(src, os.path.join(OUT, rel))
        tex = manifest.get(e['id'], {})
        img = e.get('image') or {}
        items.append({
            'id': e['id'],
            'kind': 'nebula' if kind == 'nebulae' else 'galaxy',
            'name': e['name'],
            'catalog': e.get('catalog', []),
            'type': e.get('type'),
            'distanceLy': e.get('distanceLy'),
            'preview': 'data-raw/review/' + rel,
            'texture': 'textures/%s/%s' % (kind, tex.get('file') or e['id'] + '.jpg'),
            'originalPx': [w, h],
            'originalMB': round(os.path.getsize(src) / 1e6, 1),
            'credit': img.get('credit'),
            'licence': img.get('licence'),
            'pageUrl': img.get('pageUrl'),
            'colourNote': img.get('colourNote'),
            'detailPx': tex.get('detailPx'),  # real picture detail across the game texture
            'placement': tex.get('placement'),
            'coversWholeObject': img.get('coversWholeObject'),
        })
        print('%-9s %-18s %5dx%-5d %6.1f MB' % (items[-1]['kind'], e['id'], w, h, items[-1]['originalMB']), flush=True)

os.makedirs(OUT, exist_ok=True)
io.open(os.path.join(OUT, 'catalog.json'), 'w', encoding='utf-8', newline='\n').write(json.dumps({'items': items}, ensure_ascii=False, indent=1) + '\n')
print(len(items), 'photographs listed')
