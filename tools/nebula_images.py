"""Collect reference-image metadata for nebulae from djangoplicity archives
(ESA/Hubble, ESA/Webb, ESO, NOIRLab). Fetches HTML pages only, never images.

  python -I tools/nebula_images.py search <archive> <term> [...]
      archive: hubble | webb | eso | noirlab ; prints candidate id, size, title
  python -I tools/nebula_images.py info <archive>:<id> [...]
      prints JSON with size, formats, coordinates box, colours/filters, credit
  python -I tools/nebula_images.py head <url> [...]
      HEAD request: Content-Length / Content-Type

Pages are cached under data-raw/nebulae/cache/pages/.
"""
import hashlib
import html
import json
import os
import re
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "data-raw", "nebulae", "cache", "pages")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"

ARCHIVES = {
    "hubble": ("https://esahubble.org", "/images/"),
    "webb": ("https://esawebb.org", "/images/"),
    "eso": ("https://www.eso.org", "/public/images/"),
    "noirlab": ("https://noirlab.edu", "/public/images/"),
}
LICENCE = {"hubble": "CC BY 4.0", "webb": "CC BY 4.0", "eso": "CC BY 4.0", "noirlab": "CC BY 4.0"}


def fetch(url):
    os.makedirs(CACHE, exist_ok=True)
    fn = os.path.join(CACHE, hashlib.sha1(url.encode()).hexdigest() + ".html")
    if os.path.exists(fn):
        with open(fn, encoding="utf-8") as f:
            return f.read()
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    data = urllib.request.urlopen(req, timeout=60).read().decode("utf-8", "replace")
    with open(fn, "w", encoding="utf-8") as f:
        f.write(data)
    return data


def head(url):
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": UA})
    try:
        r = urllib.request.urlopen(req, timeout=60)
        return {"url": url, "status": r.status, "bytes": int(r.headers.get("Content-Length") or -1),
                "type": r.headers.get("Content-Type")}
    except Exception as e:  # noqa: BLE001
        return {"url": url, "error": str(e)}


def search(arch, term):
    base, path = ARCHIVES[arch]
    h = fetch(base + path + "?search=" + urllib.parse.quote(term))
    out = []
    for m in re.finditer(r"id: '([^']+)',\s*title: '([^']*)',\s*width: (\d+),\s*height: (\d+)", h):
        out.append((m.group(1), int(m.group(3)), int(m.group(4)), html.unescape(m.group(2))))
    return out


def text_of(fragment):
    t = re.sub(r"<[^>]+>", " ", fragment)
    return re.sub(r"\s+", " ", html.unescape(t)).strip()


def row(h, label):
    m = re.search(r'<t[hd][^>]*>\s*' + re.escape(label) + r'\s*</t[hd]>\s*<td[^>]*>(.*?)</td>', h, re.S)
    return text_of(m.group(1)) if m else None


def sexa_ra(s):
    p = [float(x) for x in s.replace(":", " ").split()]
    while len(p) < 3:
        p.append(0.0)
    return 15.0 * (p[0] + p[1] / 60 + p[2] / 3600)


def sexa_dec(s):
    s = s.replace("°", " ").replace("&deg", " ").replace("'", " ").replace('"', " ").replace(";", " ")
    neg = s.strip().startswith("-")
    p = [abs(float(x)) for x in s.split()]
    while len(p) < 3:
        p.append(0.0)
    v = p[0] + p[1] / 60 + p[2] / 3600
    return -v if neg else v


def info(arch, iid):
    base, path = ARCHIVES[arch]
    page = base + path + iid + "/"
    h = fetch(page)
    res = {"archive": arch, "id": iid, "pageUrl": page, "licence": LICENCE[arch]}
    t = re.search(r"<h1[^>]*>(.*?)</h1>", h, re.S)
    res["title"] = text_of(t.group(1)) if t else None
    res["type"] = row(h, "Type:")
    size = row(h, "Size:")
    if size:
        m = re.match(r"(\d+)\s*x\s*(\d+)", size)
        if m:
            res["origW"], res["origH"] = int(m.group(1)), int(m.group(2))
    # formats: anchor + size text that follows
    fmts = []
    for m in re.finditer(r'<a href="([^"]+)">([^<]+)</a>\s*</span>\s*<span class="archive_dl_size">\s*(?:<div>)?\s*([\d.]+\s*[KMG]B)', h):
        u = m.group(1)
        if u.startswith("/"):
            u = base + u
        fmts.append({"label": m.group(2).strip(), "url": u, "size": m.group(3)})
    res["formats"] = fmts
    ra, dec = row(h, "Position (RA):"), row(h, "Position (Dec):")
    res["raText"], res["decText"] = ra, dec
    try:
        res["centreRaDeg"] = round(sexa_ra(ra), 5) if ra else None
        res["centreDecDeg"] = round(sexa_dec(dec), 5) if dec else None
    except ValueError:
        res["centreRaDeg"] = res["centreDecDeg"] = None
    res["fovText"] = row(h, "Field of view:")
    res["orientationText"] = row(h, "Orientation:")
    m = re.search(r"North is ([\d.]+)\s*°?\s*(left|right) of vertical", res["orientationText"] or "")
    if m:
        # positive = north rotated clockwise (to the right) from image-up
        res["northAngleDeg"] = float(m.group(1)) * (1 if m.group(2) == "right" else -1)
    m = re.search(r"([\d.]+)\s*x\s*([\d.]+)\s*(arcminutes|arcseconds|degrees)", res["fovText"] or "")
    if m:
        k = {"arcminutes": 1, "arcseconds": 1 / 60, "degrees": 60}[m.group(3)]
        res["fovArcmin"] = [round(float(m.group(1)) * k, 3), round(float(m.group(2)) * k, 3)]
    # colours & filters table
    cf = re.search(r"Colou?rs (?:&amp;|&) filters</h3>(.*?)</table>", h, re.S)
    res["filters"] = text_of(cf.group(1))[:600] if cf else None
    cr = re.search(r'<div class="credit">(.*?)</div>', h, re.S)
    res["credit"] = text_of(cr.group(1)) if cr else None
    desc = re.search(r'<div class="description">(.*?)</div>', h, re.S)
    res["desc"] = text_of(desc.group(1))[:500] if desc else None
    return res


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    cmd = sys.argv[1]
    if cmd == "search":
        arch = sys.argv[2]
        for term in sys.argv[3:]:
            print(f"== {arch} '{term}'")
            for r in search(arch, term)[:int(os.environ.get("N","12"))]:
                print(f"  {r[0]:28s} {r[1]:6d}x{r[2]:<6d} {r[3]}")
    elif cmd == "info":
        out = []
        for a in sys.argv[2:]:
            arch, iid = a.split(":", 1)
            try:
                out.append(info(arch, iid))
            except Exception as e:  # noqa: BLE001
                out.append({"archive": arch, "id": iid, "error": str(e)})
        print(json.dumps(out, indent=1, ensure_ascii=False))
    elif cmd == "head":
        for u in sys.argv[2:]:
            print(json.dumps(head(u)))


if __name__ == "__main__":
    main()
