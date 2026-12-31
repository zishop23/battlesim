# BATTLESIM: project notes

A 2D theatre-level military simulation. The player commands one side's naval, air and (later) land forces against an AI commander, in historical or modern conflicts anywhere on Earth. Every domain runs on physics as detailed as SUBSIM's (the owner's submarine game, repo `zishop23/submarine`): what a unit can see, reach and hit comes from sound, radar, terrain, weather and fuel, not from dice.

The full feature and physics breakdown is the owner's doc "Theatre milsim: feature and physics breakdown" (claude.ai/artifact/GBu3UgpSrD11JrCbNh7EdC). These notes hold the decisions; the doc holds the detail.

The whole goal is in `docs/PLAN.md` (copied from that doc). What each build step contains, how to check it and how each session runs: `docs/BUILD_GUIDE.md`. Build every piece so the later parts of the plan can be added to it; if the plan and these notes disagree, these notes win.

Read this file first, then the build guide's section for the step. Work on one build step per session, test it, commit when it works.

## SUBSIM is the reference

SUBSIM (public repo `zishop23/submarine`, playable at https://zishop23.github.io/submarine/) is the owner's finished submarine game and the standard this project is held to. Clone it read-only when a step touches sea, sensors, controls or displays (`git clone --depth 1 https://github.com/zishop23/submarine`), read its `CLAUDE.md` first (it has a code map), then only the parts of `index.html` needed. Take from it:

- **Look and feel of command:** control-room panels, the tactical plot, contact list, event log, helm controls, right-click steering, gentle trackpad zoom (`wheelK`), the mission review (truth against your picture).
- **The acoustic model:** sound by pitch, the layer, convergence zones, transmission loss by frequency and angle (`World.tl`, `crossLoss`), noise by speed and cavitation, echo strength by aspect (`echoTS`).
- **Tracking:** bearings-only target motion analysis, Doppler, cross bearings, solution quality, error areas (the enemy datum ellipse).
- **How the enemy searches:** bearing-only reports, crossing bearings, reaction delays, helicopters dipping on both sides of the layer, sonobuoys.
- **Weapons:** wire-guided torpedoes, seekers, decoys, finite loads.

Port the physics into the shared core in TypeScript; don't copy the single-file structure.

## Design rules (from the owner)

- As realistic and physically detailed as possible. No arcade / standard / realistic presets.
- 2D, control-room and staff-map style displays. Real commanders see reports and plots, not the battlefield.
- The player can command an entire battle alone. This works because:
  - Missions are planned ahead (route, area, timing, conditions such as "return below 30% fuel" or "retreat if damaged") and then run without live management.
  - Two levels: commander level (missions and reports) by default; the player can take direct command of any one unit at a key moment, SUBSIM-style, while everything else keeps following orders.
- Player units never act on their own initiative. A carrier group, air wing, submarine or army unit moves or attacks only when the player orders it. They do follow standing orders the player sets: self-defence (shooting down an incoming missile, evading a torpedo), weapons hold / tight / free, return fire.
- The game alerts the player when a unit finishes its orders, is idle, or comes under threat, and slows time compression automatically for it.
- The enemy AI does act on its own initiative, by its doctrine.
- The AI never cheats. Every AI commander and unit acts only on what its own sensors and reports give it, with their delays and errors, the same rules as the player.
- **Every type has its own top-down silhouette**, drawn to match the real thing's outline, so types are told apart at a glance: an F-35's diamond wing and twin canted tails vs an F/A-18's trapezoid wing and leading-edge extensions vs a Growler's wingtip pods; a Ford's island set further aft vs a Nimitz's; a destroyer vs a frigate vs a carrier; a submarine's sail and hull shape by class. Silhouettes are simple vector outlines stored with each type's data sheet (drawn in-house from public reference views), pointing along the unit's heading and coloured by side. Zoomed out they keep a readable fixed size; zoomed in far enough, ships and submarines are drawn to true scale. A toggle can switch to standard military map symbols.
- **Right-click steering is standard for every unit that moves** (ships, submarines, aircraft, later ground units), as in SUBSIM: with a unit selected, right-click on the map turns it toward that point at once. On a Mac trackpad, Control+click and Option+click do the same (two-finger click counts as a right-click). It stays a quick, always-available control alongside planned routes and missions, and it is recorded as an ordinary order.
- **Surface ships get the same sensor detail as submarines:** hull-mounted sonar, towed arrays, variable-depth sonar, their helicopters' dipping sonar and sonobuoys, radar and radar intercept, each with SUBSIM-level physics (the layer, noise by speed, aspect, pitch). The player commanding a destroyer or frigate tracks submarines with these just as SUBSIM's enemy ships do, and its own noise by speed matters.
- **Timed joint strikes are a core feature.** The player plans strikes across ships, submarines and aircraft (carrier air wings and air force bombers and fighters alike) on one shared timeline:
  - Routes of waypoints for any unit, each waypoint able to carry a required arrival time; the game works out the speeds (and climbs and descents) to meet it, or says it can't within fuel and performance.
  - Release points on the route: which weapon or decoy, how many, at what time or place. For example a B-2 releases its weapons at one point at an exact time while decoys go out somewhere else at a different time.
  - Everything can be timed against one reference time (H-hour), so ship-launched missiles, bombers, jammers, decoys and escorts arrive in the intended order.
  - A planning view shows the whole strike as a timeline (who is where, when, releasing what) and checks it before launch: fuel, weapon reach, flight times of the weapons themselves, tanker meetings, and conflicts such as two groups using the same airspace at once.
  - Once launched, it runs without live management; units follow their timing and report deviations (late, early, a weapon not released), and the player can retime or abort.
- Weapons are finite: loadout choice, weapon-to-target choice, salvo size, depletion, resupply and attrition are central, above all for air and sea.
- Every platform, weapon and sensor type has its own data sheet. Modern figures come from public sources and are estimates: store a likely value plus a range and a source.

## Decided so far

- **First setting:** a Taiwan conflict, China against the United States and its allies. The player commands the allied navies, air wings and submarines (one at a time when taking direct command; all through planned missions).
- **First version:** sea and air only (navy and air force). The owner wants these first; land forces come after.
- **Specific types, not generic ones:** a Ford-class carrier is not a Nimitz, an F-35C is not an F/A-18E/F or an EA-18G Growler, a Virginia is not a Los Angeles or a Seawolf. Every unit references the data sheet of its exact type and variant. Step 1 starts with two real types; step 4 adds the types its weapons and loadouts need; step 6 fills out the first 10-20 per side.
- Land targets in the first version are fixed objects: coastal sites, airfields and missile sites.
- **Map: three rings.**
  1. Core theatre, full detail: about 15-35°N, 112-135°E (Taiwan Strait, China's coast from Shanghai to Hong Kong, the Ryukyus and Okinawa, Luzon Strait, northern Luzon, southern Kyushu, western Philippine Sea). Fine sea floor and coastline near the strait and islands, coarser in open ocean.
  2. Wider ocean, coarser detail: out to about 150°E and 10°N (Guam, mainland Japan, the transit routes).
  3. Off-map bases: Hawaii, the US West Coast, Australia, Diego Garcia. Forces from there arrive at the map edge after realistic transit times; bombers flying from them get realistic flight times.
- **Real globe geometry** from the start: great-circle distances and bearings, real horizons. No flat map (SUBSIM's flat map is fine over 100 nm, not over 1,500).
- **Time compression** up to about one hour per second, slowing automatically when something needs the player. A carrier group from Guam takes about three days to reach Taiwan at 20 kts.
- **No saves in the first version.** A scenario must be played in one sitting. Add saves before scenarios get long.
- Simulation randomness must still be seeded (never `Math.random()` or the clock in simulation code), so a run can be repeated exactly for testing and saves can be added later.

## Build order (first version)

1. Globe map of the core theatre (coastlines, sea floor), time and time compression, one ship and one aircraft moving on the player's orders.
2. The shared detection rule (signal at source, loss along the path, background noise, sensor quality) for radar, radar intercept (ESM) and sonar; tracks with error areas instead of truth.
3. Missions and standing orders; alerts.
4. Weapons, loadouts, magazines and damage for ships, aircraft and submarines.
5. The enemy AI commander (theatre, group and unit layers).
6. Data sheets for the first 10-20 platform types per side.
7. Supply: fuel, weapons, replenishment at sea, airfield stocks.
8. Taking direct command of one unit (SUBSIM-style controls for a submarine first).

Build the shared core (time, map, units, detection, communications) before the domains, so each domain is an addition, not a rewrite.

## Technology (confirmed in step 1)

- TypeScript, built with Vite, tested with Vitest, running in the browser on a 2D canvas. Published to GitHub Pages from `main` by `.github/workflows/pages.yml` (tests must pass first).
- The simulation core (`src/sim`) is kept separate from drawing (`src/ui`) and runs headless in Node. `tsconfig.sim.json` checks it without browser types, and a test fails if it uses `Math.random`, the real clock or the browser.
- Platform data as one JSON file per exact type in `data/units`, with value, range, unit and source for each figure. Sheets are checked on load.
- Map data from public datasets, preprocessed into small tiles in `public/map`. Sources, licences and format: `docs/MAP_DATA.md`. The cloud session could reach these datasets itself, so the owner had nothing to download.

### How the core fits together

- `World` holds everything as plain data and advances in fixed 1-second steps. `World.issue(command)` is the only way to change what a unit does, for the player now and for missions and the AI later; it checks the side and logs the command. Seed + scenario + command log rebuilds a run exactly.
- `src/sim/movement` has one mover per domain (`MOVERS`); submarines and ground units are further entries.
- `src/sim/events.ts` lists every kind of report and whether it is an alert; `TimeControl` drops to 1x on any alert to the player's side.
- `Performance` turns a data sheet into this run's real figures: each is drawn once per type within its range, from its own random stream, so adding types does not change others' draws. Tests can ask for the likely values.
- The screen shows only the player's own units. Step 2's tracks go beside them; the UI and AI must never read other sides' units from `World`.
- Inside the simulation: metres, seconds, kilograms and degrees. Knots, feet and pounds exist only in data files and on screen.

## Testing rule

Every simulation change gets a headless test that runs many seeded fights and reports numbers (detection ranges, hit rates, losses, times), compared before and after. Record the numbers here when an item is done, as SUBSIM's notes do.

## Done

**Step 1: the world, time and movement** (31 Dec 2026). `npm test` prints these; likely values unless a seed is named.

| Check | Result | Reference |
| --- | --- | --- |
| Nine city pairs, distance | within 0.02-0.45% | GeographicLib, WGS84 |
| Nine city pairs, bearing | within 0.3° | same |
| Radar horizon, 30 m antenna to 5 m sea-skimmer | 31.8 km | 31.8 km |
| Okinawa to Taiwan, 282 nm at 20 kn (real map) | 14.14 h, stops 1 m from the point | 14.12 h |
| Destroyer range at 20 kn / 30 kn | 4,425 nm / 1,953 nm | 4,400 nm at 20 kn |
| Destroyer 0-30 kn / 30 kn to stop | 117 s / 132 s | estimate |
| Destroyer turning circle; speed in the turn from 30 kn | 700 m; 25.5 kn | estimate; 10-20% loss |
| F/A-18E range on internal fuel, climb included, 10% reserve | 1,224 nm | about 1,267 nm |
| F/A-18E burn, full fuel: 490 kn at 35,000 ft / 480 kn at sea level | 5,374 / 11,327 lb/h | estimate |
| F/A-18E 246 nm leg at 490 kn | 30.17 min | 30.12 min |
| F/A-18E climb 500-36,000 ft / 490 to 850 kn | 4.4 min / 92 s | estimate |
| Same seed and orders | identical twice, at 60x and 3600x, and rebuilt from the command log | |
| 200 seeds, 5-95%: destroyer range at 20 kn / F/A-18E still-air cruise range | 4,073-5,151 nm / 1,435-1,661 nm | |
| Speed: 200 units for one simulated hour | 0.7 s in the cloud container | |

Decisions made in step 1, for the owner to overrule:

- A ship that reaches its last waypoint stops; an aircraft circles. A stopped ship given a course or route gets underway at cruising speed.
- A ship stops and raises an alert rather than running aground; an aircraft ordered low climbs over high ground and returns to its ordered height. This is ordinary seamanship and airmanship, not initiative.
- An aircraft out of fuel glides down and is lost. There is nowhere to land yet.
- The fuel-low alert comes at 30% for both types.
- Alerts slow time to 1x. Steadying on a course or reaching a height is only logged.
- Controls follow SUBSIM: the same steering clicks, zoom formula (`wheelK`), arrow, Page Up/Down, Space, C and H keys, and its colours. Keys 1-4 run at 1x, 60x, 600x and 3600x.
- The scenario starts paused on 10 Apr 2027 (placeholder date), 06:00 Taiwan time.

Known limits: no wind or current; the sea floor is 1 arc-minute, too coarse for harbours; many data sheet figures are estimates, or came from search summaries of the named pages because the pages could not be opened from the session, so check them in step 6.

## Open questions

- Allied forces to include beyond the US (Japan, Australia, others) and their basing.
- Which era the Taiwan scenario is set in (present day, or a few years ahead).
- Starting conditions: warning time, where forces are at the start, political limits (e.g. strikes on the mainland allowed or not).
