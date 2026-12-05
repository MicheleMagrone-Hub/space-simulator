"""Turn the researched nebula catalogue into the compact file the game loads.

Usage: python -I tools/build_nebula_data.py data-raw/nebulae/nebulae.json src/data/nebulae.json data-raw/nebulae/photos.json

Keeps what the game needs: identity, type, catalogued sky position, distance
and size, and (from the manifest written by build_photo_textures.py) the
photograph with its place on the sky: centre, field of view and orientation.
"""
import io
import json
import sys

src, out, photos_path = sys.argv[1:4]
photos = json.load(io.open(photos_path, encoding='utf-8'))
TYPES = {'emission': 'emission', 'reflection': 'reflection', 'planetary': 'planetary',
         'supernova remnant': 'remnant', 'dark': 'dark'}

data = json.load(io.open(src, encoding='utf-8'))
result = []
for n in data['nebulae']:
    img = n.get('image') or {}
    tex = photos.get(n['id'], {})
    result.append({
        'id': n['id'],
        'name': n['name'],
        'catalog': n.get('catalog', []),
        'type': TYPES[n['type']],
        'raDeg': n['raDeg'],
        'decDeg': n['decDeg'],
        'distanceLy': n['distanceLy'],
        'distanceUncertaintyLy': n.get('distanceUncertaintyLy'),
        'sizeLy': max(n['sizeLy']),
        'image': tex.get('file'),
        'thumbRect': tex.get('thumbRect'),
        # A nebula in another galaxy: that galaxy's id (the Tarantula, NGC 604).
        **({'host': n['host']} if n.get('host') else {}),
        # A close-up inside a bigger nebula's photograph: that nebula's id.
        **({'within': n['within']} if n.get('within') else {}),
        # The photograph as a flat picture on the sky.
        'frame': {k: tex[k] for k in ('fovArcmin', 'centreRaDeg', 'centreDecDeg', 'northAngleDeg', 'texW', 'texH', 'detailPx', 'dark', 'edgeLight')} if tex.get('file') else None,
        'photo': {
            'credit': img.get('credit'),
            'licence': img.get('licence'),
            'pageUrl': img.get('pageUrl'),
            'colourNote': img.get('colourNote'),
            'placement': tex.get('placement'),
        } if img else None,
    })
result.sort(key=lambda x: x['distanceLy'])
io.open(out, 'w', encoding='utf-8', newline='\n').write(json.dumps(result, ensure_ascii=False, indent=1) + '\n')
print(len(result), 'nebulae written;', sum(1 for r in result if r['frame']), 'with a photograph')
