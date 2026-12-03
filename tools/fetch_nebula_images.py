"""Download the reference photograph of every nebula in the catalogue.

Usage: python -I tools/fetch_nebula_images.py data-raw/nebulae/nebulae.json data-raw/nebulae/images

Files are saved as <id>.<ext>. Already-downloaded files are skipped. Sources
are public archives (ESO, NOIRLab, ESA/Hubble, ESA/Webb, Wikimedia Commons);
credits and licences are recorded in the catalogue.
"""
import io
import json
import os
import sys
import time
import urllib.request

src, out_dir = sys.argv[1:3]
os.makedirs(out_dir, exist_ok=True)
catalogue = json.load(io.open(src, encoding='utf-8'))['nebulae']
HEADERS = {'User-Agent': 'Mozilla/5.0 (compatible; nebula-image-fetch/1.0)'}

total = 0
failed = []
for n in catalogue:
    url = (n.get('image') or {}).get('fileUrl')
    if not url:
        failed.append((n['id'], 'no url'))
        continue
    ext = os.path.splitext(url.split('?')[0])[1].lower() or '.jpg'
    path = os.path.join(out_dir, n['id'] + ext)
    if os.path.exists(path) and os.path.getsize(path) > 10000:
        total += os.path.getsize(path)
        continue
    try:
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=120) as res, open(path, 'wb') as f:
            while True:
                chunk = res.read(1 << 16)
                if not chunk:
                    break
                f.write(chunk)
        size = os.path.getsize(path)
        total += size
        print('%-16s %6.1f MB  %s' % (n['id'], size / 1e6, url.split('/')[2]), flush=True)
    except Exception as err:  # noqa: BLE001 - report and carry on with the rest
        failed.append((n['id'], '%s: %s' % (type(err).__name__, err)))
        if os.path.exists(path):
            os.remove(path)
    time.sleep(0.5)

print('total %.0f MB in %s' % (total / 1e6, out_dir))
print('failed:', failed if failed else 'none')
