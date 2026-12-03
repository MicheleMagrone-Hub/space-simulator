"""Turn the researched galaxy catalogue into the compact file the game loads.

Usage: python -I tools/build_galaxy_data.py data-raw/galaxies/galaxies.json src/data/galaxies.json data-raw/galaxies/photos.json [data-raw/galaxies/textures.json]

photos.json is the manifest written by build_photo_textures.py: each galaxy's
photograph with its place on the sky (centre, field of view, orientation).
The optional last file is the manifest of the older 3D builder, still used for
one thing: our own galaxy seen from outside, an artist's map laid on a disc.
"""
import io
import json
import sys

src, out, photos_path = sys.argv[1:4]
photos = json.load(io.open(photos_path, encoding='utf-8'))
textures = json.load(io.open(sys.argv[4], encoding='utf-8')) if len(sys.argv) > 4 else {}
# Already painted into the Milky Way panorama the game uses as its sky.
IN_PANORAMA = {'lmc', 'smc'}
# Small galaxies that also appear inside a big neighbour's photograph: their own
# picture is shown only from close by, so they are not drawn twice.
COMPANION_OF = {'m32': 'andromeda', 'm110': 'andromeda'}

data = json.load(io.open(src, encoding='utf-8'))
result = []
for g in data['galaxies']:
    tex = photos.get(g['id'], {})
    img = g.get('image') or {}
    result.append({
        'id': g['id'],
        'name': g['name'],
        'catalog': g.get('catalog', []),
        'type': g['type'],
        'morphology': g.get('morphology'),
        'raDeg': g['raDeg'],
        'decDeg': g['decDeg'],
        'distanceLy': g['distanceLy'],
        'distanceUncertaintyLy': g.get('distanceUncertaintyLy'),
        'sizeLy': max(g['sizeLy']),
        'inclinationDeg': g.get('inclinationDeg'),
        'notes': g.get('notes'),
        'inPanorama': g['id'] in IN_PANORAMA,
        'companionOf': COMPANION_OF.get(g['id']),
        'image': tex.get('file'),
        'thumbRect': tex.get('thumbRect'),
        'frame': {k: tex[k] for k in ('fovArcmin', 'centreRaDeg', 'centreDecDeg', 'northAngleDeg', 'texW', 'texH', 'detailPx', 'dark', 'edgeLight')} if tex.get('file') else None,
        'photo': {
            'credit': img.get('credit'),
            'licence': img.get('licence'),
            'pageUrl': img.get('pageUrl'),
            'colourNote': img.get('colourNote'),
        } if img else None,
    })
result.sort(key=lambda x: x['distanceLy'])

milky_way = None
mw_tex = textures.get('milky-way')
if mw_tex:
    centre = data['milkyWay']['galacticCentre']
    milky_way = {
        'centreRaDeg': centre['raDeg'],
        'centreDecDeg': centre['decDeg'],
        'centreDistanceLy': centre['distanceLy'],
        'poleRaDeg': 192.85948,  # north galactic pole, J2000 (IAU 1958 system)
        'poleDecDeg': 27.12825,
        'sunAngleDeg': mw_tex['sunAngleDeg'],
        'spanLy': mw_tex['spanLy'],
        'image': mw_tex['file'],
        'thumbRect': photos.get('milky-way', {}).get('thumbRect') or mw_tex.get('thumbRect'),
        'detailPx': mw_tex.get('detailPx'),
        'extent': mw_tex.get('extent', 1),
        'photo': {'credit': data['milkyWay']['image']['credit'], 'licence': data['milkyWay']['image']['licence'],
                  'pageUrl': data['milkyWay']['image']['pageUrl'], 'colourNote': 'artist\'s concept based on survey data'},
    }

io.open(out, 'w', encoding='utf-8', newline='\n').write(
    json.dumps({'galaxies': result, 'milkyWay': milky_way}, ensure_ascii=False, indent=1) + '\n')
print(len(result), 'galaxies written;', sum(1 for r in result if r['frame']), 'with a photograph;',
      'Milky Way:', 'yes' if milky_way else 'not yet')
