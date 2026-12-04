# Space Simulator

A real-time 3D simulator of the Solar System and nearby stars, built with Three.js.

**Live:** https://michelemagrone-hub.github.io/space-simulator/

## Run locally

```sh
npm install
npm run dev        # development server on http://localhost:5173
npm run build      # production build in dist/
npm run preview    # serve dist/ on http://localhost:4173
```

Opening `index.html` directly from disk does not work: browsers block ES modules
and data loading from `file://`, so use one of the servers above. Once running,
everything works offline.

The raw source data used by the scripts in `tools/` (`data-raw/`) is not included
in the repository because of its size.

## Credits

- Textures: [Solar System Scope](https://www.solarsystemscope.com/textures/) (CC BY 4.0), NASA/JPL/USGS
- Stars: [HYG database](https://github.com/astronexus/HYG-Database) (CC BY-SA 4.0)
- Constellation figures: [Stellarium](https://github.com/Stellarium/stellarium), modern IAU sky culture (CC BY-SA 4.0)
- Nebula and galaxy photographs, sounds: see `public/textures/CREDITS.txt` and `public/audio/CREDITS.txt`
- Ship computer voice: [Piper](https://github.com/rhasspy/piper) speech synthesiser, "Kristin" voice (public domain)
