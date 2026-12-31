# BATTLESIM build guide

How the first version gets built, one step per session. Each step lists what it contains, what it must leave ready for later steps, and how to check it. `docs/PLAN.md` is the whole goal; `CLAUDE.md` holds the rules and decisions.

## How every session works

1. Read `CLAUDE.md`, then this guide's section for the step, then only the parts of `docs/PLAN.md` that step touches.
2. Build the step. Keep the simulation core free of drawing and browser code, so it runs headless.
3. Add or extend headless tests and run them. Report their numbers.
4. Check it in a browser (load with no console errors, try the controls).
5. Update `CLAUDE.md`: move the step to Done with its test numbers, note any new decisions or open questions.
6. Commit and push to `main`. GitHub Pages then updates the playable version.

The owner plays each step and reports back before the next one starts.

## Step 1: the world, time and movement

What the owner gets: a playable page showing the core theatre on a 2D staff map, with a clock and time compression, one US destroyer and one US aircraft that move only when ordered.

Contents:

- **Project setup:** TypeScript + Vite, a 2D canvas, folders `src/sim` (simulation core, no DOM), `src/ui` (drawing and input), `data/`, `tests/`. GitHub Pages deployment from `main` via a GitHub Actions workflow.
- **Globe geometry module** (`src/sim/geo`): latitude/longitude positions, great-circle distance and initial bearing, moving a position along a bearing, radar/visual horizon distance from heights. Tested against known values.
- **Map:** the core theatre (about 15-35°N, 112-135°E) with coastlines and land/sea, plus a sea-floor depth grid. If real datasets cannot be downloaded in the session, use a simplified placeholder and say exactly which public datasets the owner should download (with licences); the loader must accept the real data later without changes elsewhere.
- **Projection and view:** a map projection suited to the theatre, zoom and pan (gentle trackpad zoom, as SUBSIM's `wheelK`), a latitude/longitude grid, a scale bar, the cursor's position and range/bearing from the selected unit.
- **Time:** a fixed simulation step, a clock showing date and time (UTC and local), pause, and time compression from 1x up to about 3600x (one hour per second). Compression drops automatically when an alert is raised (only "order complete" exists in this step).
- **Seeded randomness:** one random generator with a seed; simulation code never uses `Math.random()` or the clock.
- **Units (core shape for all later units):** id, side, name, type, position, course, speed, altitude or depth, orders, and a reference to a data sheet. Two units of real, specific types: an Arleigh Burke-class destroyer (Flight IIA) and an F/A-18E Super Hornet, each with minimal data sheets in `data/` (top speed, cruise speed, turn rate, fuel capacity and burn, with value, range and source fields, even if only roughly filled).
- **Right-click steering (standard for every unit, now and later):** with a unit selected, right-click on the map turns it toward that point immediately; Control+click and Option+click do the same for Mac trackpads. Also keyboard and panel controls for course, speed and altitude.
- **Orders:** select a unit, then order a course, a speed (and altitude for the aircraft), or a destination or route of waypoints clicked on the map. Units do nothing without orders: no drifting, no automatic actions. Movement follows great circles, with realistic turn rates and acceleration.
- **Fuel:** burns by speed (and altitude for the aircraft). The aircraft returns nothing on its own: running out is shown, and an alert warns before it.
- **Silhouettes:** top-down vector outlines for the Arleigh Burke and the F/A-18E, stored with their data sheets, rotated to heading and coloured by side; fixed readable size when zoomed out, true scale for the ship when zoomed in. Every later type gets its own outline the same way.
- **Display:** unit silhouettes with heading lines, the planned route, a unit panel (course, speed, altitude, fuel, current order), an event log.

Leave ready for later steps: the unit and data-sheet shapes, the order system (step 3 adds missions on top of it), the alert system (later steps add alert types), and a place for sensors and tracks (step 2).

Checks:

- Headless: great-circle distances and bearings match known city pairs within 0.5%; a unit ordered to a point arrives there with the expected travel time; the same seed and orders give identical results twice; fuel use matches the data sheet.
- Browser: no console errors; zoom, pan, orders, routes and compression work; a destroyer crossing from Okinawa toward Taiwan at 20 kts takes about the right time.

## Step 2: sensors and the picture

- The shared detection rule for radar, ESM and sonar (signal at source, loss along the path, noise, sensor quality), with horizons from step 1's geometry. Radar cross-section and noise by aspect from data sheets.
- Tracks instead of truth: each side sees contacts with error areas that grow with age and shrink with better data; classification levels; reports with delays.
- A truth view for testing only.
- Checks: detection ranges against reference targets match the data sheets; a sea-skimmer appears at the horizon, not before.

## Step 3: missions, standing orders and alerts

- Missions built from step 1's orders: transit, patrol an area, escort, search, strike (strike fires nothing until step 4), each with conditions (return below a fuel level, retreat if damaged, timing).
- Standing orders per unit: weapons hold / tight / free, emission control, self-defence.
- Alerts with triage and automatic slowing of time compression.

- **Timed routes (groundwork for strike planning):** any waypoint can carry a required arrival time; the unit sets its speed to meet it, or the plan flags that it cannot (too fast for its performance, not enough fuel). Times can be set against an H-hour.

## Step 4: weapons, loadouts and damage

- **Strike planning:** release points on routes (weapon or decoy, quantity, time or place), weapon flight times included, so ship-launched missiles, bombers, jammers, decoys and escorts can be timed to arrive in a chosen order. A strike timeline view checks fuel, reach, tanker meetings and airspace conflicts before launch; during the strike units report deviations, and the player can retime or abort. Also in 4b: strike packages (units with roles: striker, escort, jammer, decoy carrier, tanker; the planner lays out routes from the roles), decoy behaviour profiles chosen at the release point (cruise-missile mimic low over the sea, brief pop-up into a radar's view then turn away, high-altitude fighter mimic, plain route), each limited by the decoy's data sheet, and jamming windows timed against H-hour and aimed at chosen radars or a sector. Check: the enemy tells decoys from real weapons only through its own sensors (headless runs: how often each profile is tracked as a missile, a fighter or a decoy).

- The specific types the weapons need, each with its own data sheet: for example a Ford- and a Nimitz-class carrier, F-35C, F/A-18E/F and EA-18G Growler, Virginia- and Los Angeles-class submarines, and US Air Force types such as the B-2, B-52, B-1B, F-22, F-35A and KC-46 tanker on the allied side, with their Chinese counterparts.

- Weapon data sheets, magazines and loadouts (aircraft loads from base stocks, ship missile cells, submarine torpedo rooms).
- Weapon flight and guidance, seekers and countermeasures, chance of a hit from the physics, salvo size and fire doctrine.
- Damage by system and compartment, not health bars.

## Step 5: the enemy AI commander

- Theatre, group and unit layers; doctrine; acts only on its own tracks; can be deceived.

**Do these first in the step 5 session (the owner's requests after 4b):**

1. **Decoy judgement that can be wrong.** Today `show()` in `picture.ts` labels any air track that climbs into view and drops away within 90 s a decoy, so the pop-up profile was called a decoy 12 times in 12, and a real missile's pop-up before impact would be too. Replace it with a tentative judgement built from what the side's sensors actually gave it: how long and how often the track was seen, by how many sensors and which kinds, the quality of the fix, speed, height history and manoeuvres, radar size where measured, and whether it was seen being released. Short, poor observation should leave a decoy and a real weapon hard to tell apart; long, good observation from several sensors should usually get it right. The label stays a judgement with a confidence, never truth. Check with seeded runs: how often each decoy profile and each real weapon is called missile, fighter, decoy or unknown, against observation time and sensor count; a real missile's terminal pop-up must not be called a decoy most of the time.
2. **Echo gets real decoys' features.** Keep the name Echo (the owner's choice). Give it the capabilities publicly described for real air-launched decoys of its kind: a programmable route of many waypoints with heights and speeds, a radar return that can be set to look like different aircraft types within its sheet's limits, loitering, and a jamming version (Echo-J) that can carry out a jamming window like a Growler's, with less power. All limited by its data sheet, with value, range and source as usual.
3. **Escort modes.** The player chooses how fighters escort, per escort or per package: close escort (stays with the protected aircraft at a set distance and position, and follows it if it is late, early or rerouted), forward sweep (flies a set distance or time ahead along the protected route to clear it), high cover (above and behind), and route or area patrol (holds a station along the route for a time window). Each keeps to its weapons doctrine and self-defence orders; the mode is the player's order, not initiative. Check: a close escort stays within its set distance when the protected bomber is delayed or rerouted; a sweep stays its set distance ahead.

Then the enemy AI itself: it must react to the decoys, jamming and strike packages only through its own picture.

## Step 5b: the enemy theatre commander

Step 5 built the reactive layer ("First Watch"): it answers what its picture shows, and ships and submarines fight from their patrols. 5b adds the layer above it, which takes the initiative.

- **Plans its own operations** from its own picture and its own forces: where to patrol and search, when to concentrate, what to strike and with what. It uses exactly the player's tools through `World.issue`: missions, groups, timed routes, H-hour, strike packages with roles, release points, escorts, its own decoys and jamming. Nothing the player cannot do.
- **Finds before it shoots.** A strike needs a target it holds well enough to aim at; it sends scouts (patrol aircraft, airborne radar, submarines, radar intercept) to find and keep a track, and a target lost or grown too uncertain can cancel or retarget the strike. Its reports arrive late and wrong like the player's.
- **Doctrine from public descriptions** of PLA thinking instead of the made-up thresholds: layered defence outward from the coast, massed and timed missile salvos meant to saturate a group's defences, co-ordinated attacks from several directions and platforms, and keeping reserves. Record each doctrine choice with its public source, like a data sheet figure, and mark what is a game assumption.
- **Weighs cost and risk:** finite weapons and aircraft, what it has already lost, the time aircraft need to rearm and refuel, and whether a strike is likely to get through what it believes the defences to be.
- **Can be deceived and can deceive:** it reacts to what decoys and jamming make it believe, and uses its own decoys and jamming the same way.
- **Two levels again:** the theatre layer sets objectives and launches operations; First Watch and each unit carry them out and keep defending themselves.

Checks (headless, seeded): moving hidden allied units it has not detected never changes its plans; it never strikes a target it never tracked; given a carrier group it holds well, it plans a timed salvo from more than one direction, and given one it holds poorly it scouts first; salvo size and timing against a defended group compared with the step 4a raid figures; it keeps a reserve; the same seed and orders replay identically.

## Step 6: data sheets

- The first 10-20 platform types per side for the Taiwan scenario, from public sources, each figure with a range and source.

**Also in step 6: three gaps left by step 5b's enemy commander** (the owner's decision to fold them in here). The new Chinese types this step adds should be put to use by the theatre layer (`src/sim/theatre.ts`, `docs/FIRST_WATCH.md`):

1. **Strikes from the air and from under the sea, not only from ships.** Add the bomber and strike types it needs (for example the H-6N, which can refuel in the air, with its air-launched anti-ship and land-attack missiles, and strike fighters) and let the theatre layer build packages that mix ship salvos, bomber and fighter releases and submarine attacks, timed against one H-hour as the player's are.
2. **Strikes on land targets.** Let it plan strikes on fixed allied sites it knows about, such as airfields (Kadena), with the same rules: the site must be charted or reported, the salvo is sized to the target and what it believes the defences to be, and reserves are kept.
3. **More than one operation at a time.** Replace the single highest-ranked target with a list of objectives: it can run several operations at once (a strike on one group, a search for another, an airfield strike), share out its forces and weapons between them, and keep a reserve for a new threat.

Record each doctrine choice in `docs/FIRST_WATCH.md` with its public source, as in 5b. Checks: moving undetected allied units still changes nothing; a mixed air and sea package arrives within its planned window; a land strike is never planned against a site it has not charted or had reported; with two well-held targets and enough forces it runs two operations and still keeps a reserve; the same seed replays identically.

## Step 6b: the scenario menu

The owner wants the general situation chosen from a set of options, with the enemy given one clear objective so every mission has a purpose.

- A start screen lists the scenarios. First set, all sea and air, in the Taiwan theatre: **break a blockade of Taiwan** (the enemy holds a blockade line and turns back or sinks shipping; the player gets ships through), plus a few more of the same kind, such as escorting a reinforcement convoy to Taiwan, defending the Okinawa bases against strikes, and stopping an invasion fleet's crossing. Each scenario is a data file, so more can be added without code changes.
- Each scenario file holds: the enemy's fixed objective, which the theatre commander (5b, step 6) is given and pursues by doctrine without changing it; the player's objective; win and loss conditions (for example ships through, ships lost, the line broken or held, time out); a time limit; the forces on each side and where they start, with seeded variation inside set areas; political limits such as no strikes on the mainland; and the weather and sound layer.
- The game reports progress against both objectives as it runs, and at the end a summary: objectives met, losses on each side, weapons used. The mission review (truth against your picture) comes from SUBSIM.
- Checks: each scenario loads and plays to its end headless at high time compression; the enemy commander's actions in each serve its objective (in a blockade it holds the line rather than wandering off to strike elsewhere); win and loss conditions trigger correctly on constructed cases; the same seed replays identically.

## Step 7: supply

- Fuel and weapons stocks at bases, replenishment at sea, tankers, sortie generation.

## Step 8: taking direct command

- **Fighter cockpit:** one aircraft's 2D cockpit suite (flight data, radar, tactical situation display, radar warning receiver, stores and master arm, countermeasures, target lock), flown with heading, altitude, speed and manoeuvre commands (break, beam, notch, crank, drag), firing and defending with the same sensor and missile physics as the rest of the game. First for the F/A-18E, then per type.

- Select one unit and run it with full controls; SUBSIM-style submarine controls first (its acoustic model ported over).

## How to ask for the next step

Paste this into a new session, with the step number:

> Read CLAUDE.md and docs/BUILD_GUIDE.md, then build step N. Keep to the design rules and the build guide's session routine: headless tests with numbers, a browser check, update CLAUDE.md, commit and push to main. Tell me what you built, the test numbers, and anything I need to do or decide.

Report problems or changes in your own words in the same session; ask it to record any new decision in `CLAUDE.md`.
