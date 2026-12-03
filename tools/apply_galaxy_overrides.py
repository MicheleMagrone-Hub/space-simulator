"""Replace a galaxy's photograph in the researched catalogue with a better one.

Usage: python -I tools/apply_galaxy_overrides.py data-raw/galaxies/galaxies.json

Reads tools/galaxy_image_overrides.json (which says why each replacement was
made and how the new photograph was placed on the sky) and swaps the `image`
entry of the galaxies listed there. Run it before build_nebula_textures.py; the
photograph itself goes in data-raw/galaxies/images/<id>.jpg. Running it twice is
safe.
"""
import io
import json
import os
import sys

src = sys.argv[1]
overrides = json.load(io.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'galaxy_image_overrides.json'), encoding='utf-8'))
data = json.load(io.open(src, encoding='utf-8'))
done = []
for g in data['galaxies']:
    o = overrides.get(g['id'])
    if not o:
        continue
    if g['image'].get('pageUrl') != o['image']['pageUrl']:
        g['replacedImage'] = g['image']
    g['image'] = o['image']
    done.append(g['id'])
io.open(src, 'w', encoding='utf-8', newline='\n').write(json.dumps(data, ensure_ascii=False, indent=1) + '\n')
print('photographs replaced:', ', '.join(done))
