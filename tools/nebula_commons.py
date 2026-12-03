"""Search Wikimedia Commons for nebula photographs and print licence/author/size
metadata (no image download).

  python -I tools/nebula_commons.py search "<query>" [limit]
  python -I tools/nebula_commons.py file "File:Name.jpg" [...]
"""
import json
import re
import sys
import urllib.parse
import urllib.request

API = "https://commons.wikimedia.org/w/api.php"
UA = "NebulaCatalogScript/0.1 (python research script)"


def call(params):
    params.update({"action": "query", "format": "json", "formatversion": "2"})
    req = urllib.request.Request(API + "?" + urllib.parse.urlencode(params), headers={"User-Agent": UA})
    return json.load(urllib.request.urlopen(req, timeout=60))


def strip(s):
    return re.sub(r"<[^>]+>", "", s or "").strip()


def describe(pages):
    out = []
    for p in pages:
        ii = (p.get("imageinfo") or [{}])[0]
        md = ii.get("extmetadata", {})
        g = lambda k: strip(md.get(k, {}).get("value"))  # noqa: E731
        out.append({
            "title": p["title"],
            "pageUrl": ii.get("descriptionurl"),
            "fileUrl": ii.get("url"),
            "width": ii.get("width"), "height": ii.get("height"), "bytes": ii.get("size"),
            "mime": ii.get("mime"),
            "licence": g("LicenseShortName"), "artist": g("Artist"), "credit": g("Credit")[:200],
            "desc": g("ImageDescription")[:300],
            "thumb2000": ii.get("thumburl"),
        })
    return out


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    props = {"prop": "imageinfo", "iiprop": "url|size|mime|extmetadata", "iiurlwidth": "2000"}
    if sys.argv[1] == "search":
        lim = sys.argv[3] if len(sys.argv) > 3 else "15"
        d = call(dict(props, generator="search", gsrsearch=sys.argv[2], gsrnamespace="6", gsrlimit=lim))
        pages = sorted(d.get("query", {}).get("pages", []), key=lambda p: p.get("index", 0))
    else:
        d = call(dict(props, titles="|".join(sys.argv[2:])))
        pages = d.get("query", {}).get("pages", [])
    for r in describe(pages):
        print(json.dumps(r, ensure_ascii=False))


if __name__ == "__main__":
    main()
