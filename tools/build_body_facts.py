"""Copy the researched solar-system facts into the compact file the game's
information card reads.

Usage: python -I tools/build_body_facts.py src/data/body-facts.json data-raw/facts/solar-system.json [more.json ...]

Sources (listed in the input file): JPL Solar System Dynamics physical
parameters and satellite mean elements, NASA NSSDC planetary fact sheets, NASA
Science pages. Only the fields the card shows are kept.
"""
import io
import json
import sys

out, sources = sys.argv[1], sys.argv[2:]
KEEP = ('type', 'massKg', 'meanRadiusKm', 'densityGcm3', 'surfaceGravityMs2', 'escapeVelocityKmS',
        'rotationPeriodHours', 'retrograde', 'tidallyLocked', 'solarDayHours', 'axialTiltDeg', 'orbits',
        'semiMajorAxisKm', 'orbitalPeriodDays', 'eccentricity', 'inclinationDeg', 'meanTemperatureK',
        'temperatureNote', 'atmosphere', 'knownMoons', 'discovered', 'summary', 'spectralType',
        'luminosityW', 'surfaceTemperatureK', 'ageYears', 'rotationNote')
# Moons that go round their planet backwards. (In the source files "retrograde"
# describes the spin; Phoebe's entry used it for the orbit, its spin is ordinary.)
BACKWARD_ORBIT = {'triton', 'phoebe'}
ORDINARY_SPIN = {'phoebe'}
result = {}
for src in sources:
    data = json.load(io.open(src, encoding='utf-8'))
    for bid, body in data['bodies'].items():
        result[bid] = {k: v for k, v in body.items() if k in KEEP and v is not None and v is not False}
        # The long note is only needed where there is no plain rotation period to show.
        if 'rotationPeriodHours' in result[bid]:
            result[bid].pop('rotationNote', None)
        if bid in BACKWARD_ORBIT:
            result[bid]['backwardOrbit'] = True
        if bid in ORDINARY_SPIN:
            result[bid].pop('retrograde', None)
io.open(out, 'w', encoding='utf-8', newline='\n').write(json.dumps(result, ensure_ascii=False, indent=1) + '\n')
print(len(result), 'bodies written')
