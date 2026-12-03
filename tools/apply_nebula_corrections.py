"""Correct where each nebula photograph sits on the sky.

Usage: python -I tools/apply_nebula_corrections.py data-raw/nebulae/nebulae.json

The "Position (RA/Dec)" printed on an ESO / NOIRLab / ESA image page is the sky
position of a reference pixel, which is not always the middle of the picture.
build_nebulae.py takes it as the centre; for the photographs listed in
nebula_centre_corrections.json (worked out from each page's reference pixel)
that was wrong by up to 43 arcminutes. This script writes the true centres into
the catalogue and keeps the page's value alongside. Run it after
build_nebulae.py and before build_nebula_textures.py. Running it twice is safe.
"""
import io
import json
import os
import sys

src = sys.argv[1]
fixes = json.load(io.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'nebula_centre_corrections.json'), encoding='utf-8'))
data = json.load(io.open(src, encoding='utf-8'))
done = []
for n in data['nebulae']:
    fix = fixes.get(n['id'])
    if not fix:
        continue
    img = n['image']
    if 'listedPositionRaDeg' not in img:
        img['listedPositionRaDeg'], img['listedPositionDecDeg'] = img['centreRaDeg'], img['centreDecDeg']
    img['centreRaDeg'], img['centreDecDeg'] = fix['centreRaDeg'], fix['centreDecDeg']
    img['centreNote'] = 'centre computed from the page\'s reference pixel; the listed position is that pixel, not the centre'
    done.append(n['id'])
io.open(src, 'w', encoding='utf-8', newline='\n').write(json.dumps(data, ensure_ascii=False, indent=1) + '\n')
print(len(done), 'centres corrected:', ', '.join(done))
