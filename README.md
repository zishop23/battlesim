# BATTLESIM

A 2D theatre-level military simulation, in the browser. Play it at https://zishop23.github.io/battlesim/

- `CLAUDE.md`: design rules, decisions and what is done
- `docs/PLAN.md`: the whole goal; `docs/BUILD_GUIDE.md`: the build steps
- `docs/MAP_DATA.md`: map sources, licences and format

## Working on it

    npm install
    npm run dev      # play locally
    npm test         # headless tests, with their numbers
    npm run build    # type check and build to dist/

`src/sim` is the simulation and runs without a browser; `src/ui` draws it and takes input; `data/` holds one data sheet per unit type and the scenarios. Pushing to `main` tests, builds and publishes the page.

`?seed=5` in the address picks a different run; without it the seed is 1. `?truth` shows where everyone really is, for testing only.

Map: Natural Earth; NOAA ETOPO1; SRTM and GMTED2010 courtesy of the U.S. Geological Survey.
