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
  - **Strike packages:** the player can build a package rather than set up each unit alone: pick the units, give each a role (striker, escort, jammer, decoy carrier, tanker), set H-hour, and the planner lays out each one's route and times from its role, which the player can then change unit by unit.
  - **Decoy behaviour profiles,** chosen per decoy or group at the release point: mimic a cruise missile (low over the sea at missile speed), show briefly in an enemy radar's view and then turn away (to look like more weapons released), mimic a fighter on an ordinary high-altitude sortie, or a plain route. A decoy is limited by its own data sheet (speed, range, height, how big it looks to radar and whether it can carry a jammer), and the enemy can only tell it apart from the real thing with its own sensors and reports.
  - **Jamming windows:** a jammer's task can be timed (from H-5 to H+10, say) and aimed at chosen radars or a sector, so it is active when the missiles or decoys need it.
  - **Escort modes,** chosen by the player per escort or package: close escort (stays with the protected aircraft and follows it if it is late or rerouted), forward sweep (a set distance or time ahead along the route), high cover, and route or area patrol. The mode is an order, not initiative; doctrine and self-defence still apply.
  - **Decoys are judged, not revealed.** The enemy's label for an air track (missile, fighter, decoy) is a judgement with a confidence built only from its own sensors' observations, and can be wrong: brief, poor observation leaves decoys and real weapons hard to tell apart.
  - **Echo** stays a fictional name (the owner's choice) but gets the features publicly described for real air-launched decoys: programmable multi-waypoint route, a radar return set to look like chosen aircraft, loitering, and a jamming version (Echo-J).
- **Taking command of a single aircraft gives a cockpit suite, as SUBSIM gives a submarine's control room.** 2D displays, no outside view: the flight data (heading, speed, altitude, g, fuel), the radar display, the tactical situation display, the radar warning receiver, the stores and weapons page with master arm, the countermeasures panel (chaff, flares, jammer, programs) and target lock. The player flies it with commands, not a stick: heading, altitude and speed, plus defensive and attack manoeuvres (break turn, beam, notch, crank, drag, climb, dive). Each type gets its own suite, so an F-35's single wide touchscreen differs from an F/A-18's separate screens. Built from public descriptions, with the same physics the rest of the game uses.
- Weapons are finite: loadout choice, weapon-to-target choice, salvo size, depletion, resupply and attrition are central, above all for air and sea.
- Every platform, weapon and sensor type has its own data sheet. Modern figures come from public sources and are estimates: store a likely value plus a range and a source.

## Decided so far

- **First setting:** a Taiwan conflict, China against the United States and its allies. The player commands the allied navies, air wings and submarines (one at a time when taking direct command; all through planned missions).
- **First version:** sea and air only (navy and air force). The owner wants these first; land forces come after.
- **Specific types, not generic ones:** a Ford-class carrier is not a Nimitz, an F-35C is not an F/A-18E/F or an EA-18G Growler, a Virginia is not a Los Angeles or a Seawolf. Every unit references the data sheet of its exact type and variant. Step 1 starts with two real types; step 4 adds the types its weapons and loadouts need; step 6 fills out the first 10-20 per side.
- Land targets in the first version are fixed objects: coastal sites, airfields and missile sites.
- **Scenarios are chosen from a menu** (the owner's decision). The player picks the general situation, for example breaking a Chinese blockade of Taiwan. Each scenario gives the enemy one clear, fixed objective (hold the blockade line, for instance) that its theatre commander pursues by doctrine; how it pursues it is up to the AI, what it is after is not open-ended. Each scenario also sets the player's objective, how a side wins or loses, the time limit, the starting forces and political limits. Starting positions can vary by seed within the scenario's bounds.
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
- **Missions** (`src/sim/missions`): `types.ts` is what the player asks for (`MissionSpec`, plain data), `track.ts` lays patrol and search tracks, `plan.ts` works a mission through before it starts (speeds, times, fuel, problems) and `runner.ts` carries it out. The runner gives ordinary orders through the same checks as the player's, but they are not logged as commands: only the player's plan is, and a replay works the rest out again. Groups, H-hour, missions and "back to mission" are `{ side, plan }` commands to `World.issue`. The step 5 AI should use the same door.
- The planner and the runner share `speedFor` in `plan.ts`, so the plan's word and the unit's behaviour agree. The runner checks its speed against the next required time every 10 seconds. A tanker meeting ends a stretch of the route as a required time does.
- `src/sim/movement` has one mover per domain (`MOVERS`); submarines and ground units are further entries.
- `src/sim/events.ts` lists every kind of report and its level: critical and alert slow time to 1x, a notice waits in the alert list without slowing anything, a log entry is only written down.
- `Performance` turns a data sheet into this run's real figures: each is drawn once per type within its range, from its own random stream, so adding types does not change others' draws. Tests can ask for the likely values.
- The screen and the AI see their own units and `world.contacts(side)`, never other sides' units from `World`. The one exception is `src/ui/truth.ts`, the testing view (`?truth` in the address, off by default).
- **Sensing** (`src/sim/sensors`): every sensor works in decibels with one rule in `detect.ts`: signal, loss, noise and sensor quality give an excess, and the excess gives a chance on each look. `radio.ts` is radar and radar intercept, `sound.ts` is SUBSIM's acoustics, `sensing.ts` runs the looks and sends reports. `environment.ts` holds sea state, wind, rain and the sound layer.
- **The picture** (`src/sim/picture.ts`): each side has one. Late reports from its units become tracks with a position, movement and error ellipse (drawn at twice the likely error, so it should hold the truth about 86% of the time). `tma.ts` works out range from bearings alone. A track's hidden `truthId` never leaves the simulation; `Contact` is the public form.
- A new sensor is an entry in a data sheet; a new kind of sensor is an entry in `LOOK` in `sensing.ts`. Affiliation: `civil` types are neutral, other countries' hostile, once the class is known.
- Inside the simulation: metres, seconds, kilograms and degrees. Knots, feet and pounds exist only in data files and on screen.

## Testing rule

Every simulation change gets a headless test that runs many seeded fights and reports numbers (detection ranges, hit rates, losses, times), compared before and after. Record the numbers here when an item is done, as SUBSIM's notes do.

## Done

**Step 6 · H-6N and platform coverage**

14 US and 11 Chinese sheets including one base each. The H-6N has a distinct probe silhouette and a drogue receiver. The DoD 2023 China report supports the refuelling capability. Conventional fits, receiver rate and H-6K performance proxies are assumptions. In the isolated same-side tanker fixture it went from 30% to full in 37.3 minutes including rendezvous, taking 58,086 lb at 2,000 lb/min. Still-air range to 10% was 3,304 nm at 415 kn and 33,000 ft. All 14 type, outline and refuelling tests passed.

**Step 5b · Approach geometry and full replay**

In tests/theatre.test.ts seeds 1–3, three aligned pairs requested a new station before committing any rounds. All three stopped repositioning when the track disappeared. All three separate 700 s twelve-round package replay pairs matched byte for byte. The bearing thresholds are fictional assumptions documented in docs/FIRST_WATCH.md.

**Step 5b · Timed packages and force limits**

First Watch uses World.issue for fleet concentration, paired ship releases, Echo-J and escort missions. docs/FIRST_WATCH.md distinguishes public doctrine from fictional tuning. In tests/theatre.test.ts seeds 1–3, moving a hidden ship left all three package designs identical. Each well-held carrier with one reported escort drew six YJ-18 and six YJ-83 launches from bearings 67 degrees apart. Sheet-speed ETAs rounded to H−5 through H+25 s, with H at 609 s. Echo-J transmitted all 191 sampled seconds from H−180 to H+10. Each firing ship kept at least two rounds. No escort drew eight planned rounds, five escorts exceeded the budget and drew zero. All three degraded-track replay pairs cancelled without a launch and matched exactly. A servicing jet removed air support in all three trials. Seed 17 against a single US destroyer with injected carrier-group reports, 800 s, yielded 11 interceptions and 0 hits, versus step 4a simultaneous 12 YJ-18s at 9 interceptions and 2 hits. Different geometry and stores preclude a direct effectiveness inference.

**Step 5b · Outer watch and contact quality**

Theatre objectives, group and airborne radar missions use the PRC picture and ordinary orders. See docs/FIRST_WATCH.md for public background and assumptions. In tests/theatre.test.ts five seed pairs with a hidden destroyer moved produced identical patrol and search specs. All ten runs issued zero strikes without a report or with a 20 km error. The new airborne watch changed the step 5 real sensor 600 s replay counts to 12, 10, 9 orders across seeds 1–3, still identical in each pair.

**Step 5 · First Watch commander**

First Watch enables the PRC commander in the browser. Headless scenarios opt in with commander: firstWatch. Every 20 s it ranks delivered plots, allocates air, fleet and submarine responders and uses World.issue. Ships and submarines fight from their patrols. The fighter investigates, searches a missing plot for up to 180 s from last observation, then resumes patrol. The watch aircraft continues its orbit. Longtian supplies the initial six PL-15 and two PL-10. Doctrine and thresholds are fictional. No direct access to opposing units, plans, releases or jammers. In tests/commander.test.ts all five pairs with changed hidden positions gave identical initial decisions and both runs searched then resumed. Across five injected report sequences it ignored five confident decoy labels and five neutrals, investigated five uncertain hostile decoys under hold without firing and accepted five shots after tight. First Watch seeds 1–3 at 600 s gave 12, 8 and 12 accepted fire orders (not hits), four PRC plots each and three identical replay pairs. Chromium checked package stock rejection, start, H-hour edit and abort.

**Step 5 · Escort modes**

In the package editor choose close escort, forward sweep by seconds or distance, high cover, timed area patrol or the existing independent route. Station modes follow the selected aircraft through changes and wait for it to launch. Area patrol follows the existing patrol planner. These are movement orders and do not grant new fire permissions. In tests/escort5.test.ts across eight seeds per mode after slowing and rerouting a B-52H, final F/A-18E station errors were 0.106 nm for close, sweep and high cover. High cover held 1,400 m above. Timed patrol finished the sample 7.07–7.36 nm from the centre of its 10 nm area. These are settled positions, not maximum transient errors.

**Step 5 · Echo programming and Echo-J**

Echo profiles accept multiple legs with optional height, speed and orbit duration, plus a selectable approximate radar return. Echo-J uses separate stocks and a weaker directional H-relative jammer. Limits and returns are fictional gameplay assumptions in the two sheets. In tests/echo.test.ts seeds 1–8 all eight two-point routes completed with a 60 s orbit, each rejected an excessive speed and transmitted for 30 s (240 total). The selected bomber return stayed at the sheet ceiling.

**Step 5 · Evidence-based air track judgements**

Track confidence uses delivered fixes, sensors, observation length, height changes, manoeuvres, noisy radar size and an observed split near another air track. It is a heuristic, not a calibrated probability. In the Type 055 fixture across 12 seeds, cruise was called decoy 8 times and missile 4, pop-up decoy 12, fighter and plain each decoy 8 and fighter 4. In synthetic report tests of four profiles and all 24 missile sheets, 20 seeds each, all 560 eight-second samples were unknown. With three sensors over 160 s, 74/80 decoys and 480/480 missiles were labelled correctly, including simulated missile pop-ups. These are controlled report sequences, not measured combat performance. tests/judgement.test.ts prints each sheet at 8, 60 and 160 s.

**Step 4b: joint timeline and package orders**

Open Plan mission, choose participants, draw a common route and select Strike package & timeline. Without a drawn route each unit gets an editable starter leg along its current course. Check that leg before starting. A strike mission without an explicit release still flies over the target without firing.

- Each participant gets its own mission. The role templates suggest an arrival relative to H and an altitude. Escort, jammer and tanker routes are shortened from the shared route. An explicit waypoint time wins over the suggested slot. Escorts follow their planned route and standing orders. They do not choose targets or follow another aircraft automatically.
- Each route point can request one group of stores. Leave the release time empty for waypoint passage, or enter UTC or an H offset for a clock trigger independent of arrival. The timeline shows the first round's estimated arrival, based on the current fix and sheet speed. The preview calls Combat.check and reach, and the runner submits the live order to Combat again. The magazine, interval, doctrine and current track still govern actual launches. A release order is not confirmation of a hit.
- The timeline checks planned fuel, heights, times, available rounds, reach and tanker bookings. Tanker assignments are checked first regardless of list order. Airspace warnings compare package legs every 15 seconds for horizontal separation below 2 nm and vertical separation below 300 m. This sampling can miss brief crossings. Positions between waypoints are interpolated. Airspace warnings are advisory.
- Reopen the same panel to retime the side's shared H-hour or abort a unit or package. Abort leaves launched rounds in flight and cancels queued package rounds. Orders are logged through World.issue. The snapshot includes decoys, active jamming and release history.
- Echo is fictional. Ready compatible aircraft can load two through Weapons & damage, with 24 initially at Kadena and each US carrier. Its sheet limits speed, altitude, climb, turn, range and echo. Echo cannot jam. The low, pop-up, fighter and route profiles share the radar path with actual air returns. The opposing plot uses reported altitude history and estimated speed to suggest a category. Sensor identification takes precedence. A tentative label does not establish hostility.
- Growler jamming uses a simplified directional reduction to radar detection margin, active from the opening second up to but excluding the end. Aim by sector or follow the bearing to a selected track with a fix. The effect applies to radars in that sector, without modelling individual frequencies or seeker jamming. Decoys generate sensor tracks. There is no autonomous enemy commander to react to them yet.

All 118 tests in 16 files passed. Seeded checks in `tests/strikes.test.ts`:

| Check | Result |
| --- | --- |
| Ship waypoint release, seeds 1–12 | 12/12 released, 6–11 seconds early relative to H using the existing waypoint arrival tolerance |
| Flight end versus first ETA, same runs | 6–11 seconds early, including the waypoint timing error |
| Clock release retimed from second 300 to 330 | Fired at 330. Hold or abort prevented launch |
| Opposing plot 169 seconds after Echo release, seeds 1–12 per profile | Low cruise 12/12 missile, pop-up 12/12 decoy, high 12/12 fighter, plain route 12/12 fighter |
| Jam interval [90,110) | 20 active seconds inside sector, zero effect on the opposite bearing. Cancellation stopped transmission |
| Four tanker meetings, seeds 1–4 | Completion 21, 46, 19 and 25 seconds early |
| Replay after cancelling a two-round order | Identical snapshot, one airborne, none queued |

The profile counts describe one test geometry with a Type 055 and an airborne carrier. They are not general detection probabilities. The plain profile holds launch height, so the plot can mistake it for a fighter. Chromium checks covered the stock limit, the combined ship and jammer timeline, starting, moving H-hour, aborting, and loading and scheduling two pop-up decoys.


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
- Alerts slow time to 1x (levels since step 3). Steadying on a course or reaching a height is only logged.
- Controls follow SUBSIM: the same steering clicks, zoom formula (`wheelK`), arrow, Page Up/Down, Space, C and H keys, and its colours. Keys 1-4 run at 1x, 60x, 600x and 3600x.
- The scenario starts paused on 10 Apr 2027 (placeholder date), 06:00 Taiwan time.

Known limits: no wind or current; the sea floor is 1 arc-minute, too coarse for harbours; many data sheet figures are estimates, or came from search summaries of the named pages because the pages could not be opened from the session, so check them in step 6.

**Step 2: sensors and the picture** (31 Dec 2026). Likely values unless seeds are named.

| Check | Result | Reference |
| --- | --- | --- |
| 1 m² target high up, even chance on one look: SPY-1D(V) / Type 346A / J-16 / F/A-18E | 162 / 151 / 65 / 59 nm | data sheets, within 0.2% |
| SPY-1D(V), one look at 200, 250, 300, 350, 400 km | 96, 79, 50, 18, 0% | a chance, not a circle |
| Sea-skimmer (5 m, 0.1 m², 560 kn), 100 seeds: first tracked | 12.9-15.4 nm, middle 13.9: 78-88% of the radar horizon, never beyond; 83 s warning | horizon |
| F/A-18E finds J-16 nose-on / J-16 finds F/A-18E nose-on, side-on | 89 / 65, 110 nm | |
| F/A-18E finds J-16, clear air / 25 mm/h rain | 89 / 20 nm | |
| F/A-18E looking down at a 0.3 m² low flyer, closing / crossing | 44 nm / never (lost in sea clutter) | |
| Destroyer radar finds a Type 052D bow-on / a big container ship side-on | 27 / 35 nm | SUBSIM 24 nm |
| Type 052D's radar sees a destroyer / is intercepted by it | 27 / 37 nm | SUBSIM 65 nm |
| Ship behind Taiwan's mountains, aircraft at 15,000 ft | hidden; seen over open sea | |
| Transmission loss, 192 cases | within 0.001 dB | SUBSIM's own code |
| Hull sonar hears a Type 093B at 8 kn below the layer: no layer / 72 m / 150 m | 2.9 / 1.1 / 1.4 nm | SUBSIM the same |
| Towed array, same cases | 4.8 / 5.3 / 5.3 nm | SUBSIM the same |
| Hull sonar and towed array against a Type 039C at 5 kn | 0.8 / 0.5 / 0.7 and 1.5 / 1.8 / 1.8 nm | SUBSIM the same |
| Active hull sonar on a submarine below the layer, nose-on and side-on: no layer / 72 m | 6.0 and 8.3 / 2.2 and 3.6 nm | SUBSIM 6.0, 8.3 / 2.2, 3.5 |
| Type 052D at 15 kn: towed array / hull sonar at 10 kn / at 25 kn (72 m layer) | 26 / 18 / 13 nm | |
| Truth inside the ellipse, 20 seeds, 3,354 contacts | 84% (radar 82, intercept 84, lost 88) | 86% |
| Radar intercept at 35 nm for an hour, ellipse half-length: one listener steady / turning / two apart | 9.2 / 8.1 / 1.5 nm | |
| VLCC at 16 nm by towed array, 35 min, true error: never turning / one turn | 2.3 / 0.9 nm | |
| Ellipse after radar goes off: 10 min, 30 min, 1 h, 2 h | 1.1, 5.8, 14.7, 32.5 nm | |
| Report delay: radar / radar intercept | 4-8 / 20-58 s | |
| Same seed | identical twice, at 60x and 3600x, and rebuilt from the command log | |
| Speed: starting scenario, one simulated hour / 100 units on three sides, 15 minutes | 0.3 s / 2.4 s | |

Decisions made in step 2, for the owner to overrule:

- A contact raises an alert (and slows time) when it is found to be hostile, or when a ping is heard. New, lost and regained contacts are only logged.
- Aircraft radars start on; active sonar starts off. Ships start with only a navigation radar on and the towed array out (the owner's decision, step 3); the scenario can set each unit's state. Keys E, A and T switch them.
- Radar alone never identifies a contact; radar intercept and long listening do. A class worked out by sonar is wrong one time in ten until the exact type is known.
- There are no lookouts or visual identification yet, so a ship seen only on radar and beyond AIS range stays "unknown".
- Merchants are three real types with invented ship names. Chinese units follow looped routes and react to nothing.

Known limits: reports are always matched to the right contact, as in SUBSIM, so crowded waters never cause mix-ups; all units share one picture instantly after the report delay; weather does not change during a scenario; a target flying across a radar's line of sight over the sea is lost completely, probably too harshly at short range; no radar ducting over the sea; no Doppler from sonar; infrared figures are pure estimates and unused until step 4. Submarines have no unit yet: their sonar ranges were checked with SUBSIM's figures. Radar cross-sections, radar powers and intercept sensitivities are mostly estimates; check them in step 6. Sensing time grows with the square of the number of units, so battles of 100 or more need it made faster.

**AIS** (31 Dec 2026, the owner's decision after step 2). Merchant ships broadcast name, type, position, course and speed over VHF; the broadcast is a sensor like any other (`receive` in `sensing.ts`), limited by the radio horizon and hills.

| Check | Result |
| --- | --- |
| Destroyer hears a tanker within 2 min, 40 seeds: 10-40 / 45 / 50 nm | 100 / 43 / 0% |
| Tanker 38 nm away, over open sea / behind northern Okinawa | heard / not heard |
| Position error; ellipse half-length | 6 m; 31 m |
| Merchants within 40 nm of the destroyer identified after 2 h, 8 seeds: silent / broadcasting | 4 of 8 / 8 of 8 |
| Truth inside the ellipse, all contacts | 84%, as before |

- Warships carry AIS sets, always receive, and start silent (US practice in public reports). The player switches a ship's broadcast with key I; doing so tells the enemy at once that a warship of that flag is there, but not its type.
- Aircraft have no AIS receiver until one is found in a public source: nothing was found for the F/A-18E, and the J-16 and KJ-500 were not looked up. Patrol aircraft should get one in step 4 or 6.
- A scenario can make a merchant silent (`"ais": false`).
- Known limit: AIS is always true. Faked or stolen identities would suit the enemy AI in step 5.
- The contact list's "held by" now shows every sensor holding a contact, not just the last to report.

**Step 3: missions, timed routes, standing orders, alerts** (31 Dec 2026). A time counts as met within 60 s for a ship and 15 s for an aircraft. At a corner a unit cuts, "there" is its nearest point.

| Check | Result |
| --- | --- |
| Possible times, 60 random routes each: destroyer (146 timed points) / F/A-18E (152) | all met; middle error 1.1 / 0.8 s, worst 38 / 11 s |
| The same in pairs, 30 routes: destroyers (76) / F/A-18Es (80) | all met; worst 20 / 12 s |
| Reported arrival against the truly nearest moment, worst: ships / aircraft | 24 / 3 s |
| Plan's fuel against fuel left, worst: ships / one F/A-18E / a pair | 0.5 / 3.1 / 3.5% of a tank |
| Impossible times, destroyer asked for up to 45 kn: missed / flagged beforehand / flagged but met | 84 / 84 / 0 of 146 |
| Impossible times, F/A-18E asked for up to 1,700 kn: the same | 79 / 79 / 1 of 118 |
| Missed times that also raised an alert on the way | all |
| Destroyer and two aircraft at H, H-5 and H+2 min, H-hour moved 20 min on the way, 20 seeds | worst error 15 s |
| Return at 40% fuel, 30 F/A-18Es: turned back at / got back with | 39.8-40.0% / 25-31% |
| Return at 30%, 10 destroyers | 30.0% |
| Return level too low to get home (350 nm out): ran dry / warned of beforehand / false warnings | 18 / 18 / 0 of 36 |
| Search, F/A-18E 200 x 160 nm / destroyer 60 x 45 nm | 98% in 1.8 h / 99% in 9.6 h |
| Patrol, time outside the area | 0% |
| Escort of a turning destroyer: by destroyer (2.5 nm wanted) / F/A-18E (10 nm) | 2.1-2.5 / 9.8-10.3 nm |
| Two F/A-18Es in formation (1 nm wanted) | 0.8-0.9 nm |
| Strike: time over target / passing over a ship doing 25 kn, from the plot alone | on time / 0.4 nm |
| Steered away for 5 min, then given back | 1 s off its time |
| J-16 hears a destroyer in 3 min at 30, 80, 150, 200 nm: silent / navigation radar / all radars | 0, 0, 0, 0 / 100, 60, 30, 0 / 100, 100, 100, 100% |
| Same seed | identical at 60x and 3600x, and rebuilt from the command log |

The tests also showed two faults in step 2's tracks, now fixed: a circling aircraft's error area held it only a third of the time (tracks now learn how much a target manoeuvres), and rounding could slowly ruin a track. Truth inside the ellipse is now 89-90% over about 3,700 contacts (was 84%, 86% intended); a circling aircraft 72-80%.

Decisions made in step 3, for the owner to overrule:

- A unit steered by hand stays on the player's heading until given back ("Back to mission", key J); it does not rejoin by itself. (Confirmed by the owner.) The rest of its group carries on if it was not the leader, and follows it if it was. A speed or height set by hand lasts only until the next waypoint.
- Times are typed and shown in UTC, or against one H-hour per side. Moving H-hour moves every mission timed against it.
- A ship that would be early waits rather than go below 5 kn; an aircraft circles at a slow speed. Both leave when it is time.
- Slows time: a hostile contact, a time that cannot be met, a unit idle, fuel low, and anything worse. Only listed: mission complete, turning back, over the target.
- The planner warns but does not forbid: only plans that make no sense are refused. It warns when a unit would get back with under 5% fuel.
- Each unit turns back on its own fuel or damage; the next in the group takes the lead. The planner suggests 40% fuel for aircraft, 30% for ships and 30% damage.
- Weapons start "tight", with self-defence allowed. Step 4a implements these orders and damage.
- An intercepted warship navigation radar shows only that a ship is there, not whose.
- USS Dewey and Mace 202 were added to the starting scenario so there is something to group.

Known limits: formation places are fixed, not chosen; a group moves as fast as its slowest unit; routes are not drawn round land, only flagged; no order delay yet. The AN/SPS-73's figures, apart from its name and use, are those of a generic navigation radar. With two destroyers, the AIS check above now identifies 8 of 8 merchants even when they are silent.

**Step 4a: weapons, self-defence and damage** (31 Dec 2026)

- Open **Weapons & damage** on a selected unit. Before time starts, trade one packed cell at a time on ships with a choice. Airframes begin clean. Select a ready aircraft, choose its load and press Rearm. The base takes back unused rounds on exchange. Service tries to restore the selected load after landing.
- Choose a contact, weapon, salvo size and doctrine. Hold blocks offensive shots, tight requires hostile identification and free allows unknown tracks. Self-defence is a separate switch. Both sides use the same defensive code. Fixed enemy fields are treated as charted positions. A chart gives no live damage report.
- For step 4b, share the reach and eligibility checks in `src/sim/combat.ts`. Use the fire order with track ID, weapon ID and count at release. The simulation checks the current track and orders again before each launch. Flight, magazines, tubes, countermeasures, damaged systems, fire and flooding live in the headless simulation. The event log and map report own launches. No timeline or AI commander yet.
- SUBSIM was cloned as a read-only reference. Adapted the heavy torpedo's acceleration, wire updates and speed break, search and homing turn limits, depth tracking and decoy checks to BattleSim's one-second steps and contact estimates.

| Headless check | Result |
| --- | --- |
| US destroyer facing 1 / 4 / 12 inbound YJ-18s | 1 / 4 / 9 intercepted, 0 / 0 / 2 hits |
| Type 055 facing 1 / 4 / 12 inbound MSTs | 1 / 4 / 12 intercepted, 0 hits |
| Evading Type 093B, 20 Mk 48 runs each | 19 hits without noisemakers, 12 with |
| F-35A clean / full, 450 kn at 30,000 ft | 1,397.6 / 1,268.0 nm steady cruise estimate, down 9.3% |
| Four-round raid repeated, seed 17 | Identical snapshots for each defending side |

Raid checks use simultaneous launchers, fixed track estimates, full radar and seed 17. An incoming weapon can also miss. Torpedo checks use seeds 1–20. These are game regression checks, not estimates of real combat effectiveness. Chromium checked rearming at Kadena, changing doctrine, firing at a charted base and a magazine count going from 20 to 19.

Limits: weapon figures use sheet central values. Warning distances, seeker visibility, decoy signatures and damage effects are simplified. The tube model has independent reload clocks and a common room, with ammunition selected on firing. Countermeasure dispensers refill at service without a separate depot inventory. Step 7 handles full supply. Step 4b adds release scheduling.

**Step 4a foundations: submarine movement, platform types, carriers and airfields**

| Check | Result |
| --- | --- |
| Submarine noise at 5, 10, 15, 20 kn, 150 m down: Virginia / 093B / 039A | 120, 126, 136, 162 / 129, 138, 151, 175 / 117, 128, 151, 164 dB, SUBSIM's formula within 0.1 dB |
| Virginia, 60 to 200 m at 10 kn | 87 s |
| Type 039A battery at 4 / 10 / 20 kn; after an hour's snorkelling from flat | lasts on its air-independent plant / 8.7 / 1.0 h; 25% |
| Destroyer finds a Type 039A in 30 min, 10 seeds: 5 kn at 1 nm / 5 kn at 6 nm / 16 kn at 6 nm / snorkelling at 12 nm / at 4 nm | 10 / 0 / 10 / 6 / 10 |
| Virginia at 6 kn below a 72 m layer hears a Type 052D at 15 kn / 093B at 8 kn / 039A at 5 kn | 30 / 6 / 2 nm |
| Range on internal fuel, model against reference: F-35A / F-35C / J-20 / B-2 / B-52H / KC-46A / H-6K | within 4% (drag was worked back from these references, so this checks the model, not the figures) |
| F/A-18E lands on a carrier doing 25 kn from 150 nm; ready again | 20 min; 35 min later |
| Twelve F/A-18Es from 60 nm, one deck | all down in 27 min, never closer than 102 s |
| 30 F/A-18Es flown straight out until fuel turned them back | 30 landed, with 15-21% fuel |
| The same told to stay out | 5 of 5 lost |
| Same seed | identical, and rebuilt from the command log |

- `src/sim/bases.ts` runs landing, refuelling, launching and turning back for fuel. Landed aircraft have the status `landed`: no sensor sees them. Orders `land` (key L) and `launch`; a mission given to aircraft on deck launches them first. Bases are units of domain `land`, which never move and are not sensed.
- Combat data used by step 4a: `data/weapons` (40 sheets) and `mounts`, `loadouts`, `dispensers`, `compartments` and base `stock` in the unit sheets. An unused figure in a sheet's `figures` shifts that type's random draws, so add one only with the code that reads it.

Decisions for the owner to overrule:

- An aircraft with a base goes back by itself when only the fuel for the way home is left (standing order "Fuel", on by default), and lands when its mission is over instead of circling.
- The scenario now has USS Gerald R. Ford (two F-35Cs, one EA-18G), Kadena (two F-35As), two US and two Chinese submarines, and Longtian.
- The Type 093 is the 093B and the Type 039 the 039A; the Los Angeles is the 688i, the Virginia a Block III.

Known limits: refuelling at a base always fills the tanks and draws on no stock (step 7); no jamming. Step 4a adds damage to charted fields.

**Silhouettes and map symbols** (31 Dec 2026). Every type has its own outline in its data sheet; `tests/silhouettes.test.ts` checks each beam or span against the public figure (within 4%).

- Sizes are worked out in `src/ui/scale.ts`. Zoomed out, bigger types are drawn somewhat bigger (Ford 58 pixels, destroyer 46, frigate 44; all types 36-67) and slim hulls are widened to 8 pixels. Once true scale is larger, that is used.
- An outline part has a role: `hull`, `raised` (island, sail, superstructure, canopy: filled dark, shown at every zoom) or `detail` (lines, left out on ships drawn small).
- Key M switches to the APP-6 / MIL-STD-2525 frames: the shape says whose it is, open below for aircraft, open above for submarines, a bar on top for a base. The letters inside are ours, not the standard's icons.

**Aerial refuelling** (31 Dec 2026). `src/sim/refuel.ts`; tests in `tests/refuel.test.ts`.

| Check | Result |
| --- | --- |
| Flow by boom: F-35A / B-2 / B-52H | 2,792 / 5,999 / 6,000 lb/min (data sheets 2,800 / 6,000 / 6,000) |
| Flow by hose: F/A-18E / F-35C | 1,999 / 2,000 lb/min (data sheets 2,000) |
| 30% to full from 20 nm away: F-35A / F/A-18E / F-35C / B-2 | 14,052 lb in 10.5 min / 11,428 in 11.2 / 15,433 in 13.5 / 125,387 in 29.4 |
| Fuel lost or gained in the passing | under 0.1% of the tanker's fuel |
| Four at 30-60% fuel, all filled: F-35As (one at a time) / F/A-18Es (two) | 32 / 15 min |
| One-way range, 10% left, dry / filled up at 600 nm: F-35A | 1,599 / 2,180 nm (+581) |
| The same: F-35C / F/A-18E | 1,703 / 2,278 (+575) / 1,328 / 1,910 nm (+582) |
| Planned meetings, 20 seeds, pairs of F-35As or F/A-18Es and a tanker from one airfield | all met, 0-2 s off the time |
| The same against the plan: fuel passed / time finished / fuel afterwards | 2-5% more / 1.2 min early to 0.3 late / within 0.2 points |
| The same afterwards: next timed point / landed | 0-1 s off / all 60, with 22-60% fuel |
| Those flights without the tanker, 12 seeds: warned beforehand / turned back | 12 / 12 |
| Tanker with 35% fuel, 500 nm out, asked to fill a B-52H, 6 seeds | stopped passing in time, landed with 10% |
| Same seed | identical at any pace, and rebuilt from the command log |

- A **tanker mission** (kind `tanker`: a station, a time to be there, a finish) circles at the data sheet's refuelling speed and height. Any waypoint of another mission can carry `refuel: { tankerId, upTo }`. The order `refuel` (key F) does the same by hand. Pearl 21, a KC-46A at Kadena, was added to the scenario.
- The planner works the meeting through: whether the tanker will be there, for how long, what it can spare after its own way home and what others have been promised (`Mission.meetings`), who goes first, and the fuel and time afterwards. Planning a tanker lists who expects it. It now also warns when the standing order "Fuel" would send an aircraft home before a waypoint.
- `tanker` and `receiver` sections in the sheets have their own random streams, so they did not change any type's other figures.

Decisions for the owner to overrule:

- An aircraft on its way to a planned tanker does not turn back at the fuel that would just take it home, as long as it can reach the tanker. If the tanker is lost or leaves, it raises an alert and the usual rule applies again, which may then be too late; the planner says when a flight depends on its tanker like this.
- The lowest on fuel goes first. A tanker works its boom or its hoses, not both at once, and never gives the fuel it needs to get home.
- Aircraft wait at the meeting point for a tanker more than 50 nm away, with an alert.
- The H-6K cannot refuel in the air (the H-6N can); the KJ-500 is also left without. China has no tanker yet.

Known limits: the tanker flies a steady circle, not a racetrack; no weather or damage limits on refuelling; refuelling at the end of an escort, patrol or search track is not offered, only on the way in or on a transit. How fast each aircraft takes fuel and the refuelling speed are estimates; the KC-46A's largest offload (207,672 lb) could not be confirmed. Check them in step 6.

## Next: step 6, data sheets

The step 5b theatre layer builds on the step 5 reactive commander. See docs/FIRST_WATCH.md for sources, limits and assumptions.

Step 6 also closes three gaps in the enemy theatre commander (details in `docs/BUILD_GUIDE.md`, step 6): it strikes only with ships (add bombers such as the H-6N, strike fighters and submarine attacks to its packages), it never strikes land targets (add strikes on charted or reported allied sites such as Kadena), and it handles one target at a time (run several operations at once and keep a reserve).

Then step 6b, the scenario menu (details in `docs/BUILD_GUIDE.md`): a choice of scenarios such as breaking a blockade of Taiwan, each giving the enemy one fixed objective and setting the player's objective, win and loss conditions, time limit and forces.

## Future: do not build until the owner says so

- **AI staff officer (plans from plain language).** The player types an intent, such as "B-2s from Australia launch cruise missiles at the coastal OTH radars at 04:00; Growlers from the Ford jam those radars from 03:55; F/A-18s release decoys that act as sea-skimming missiles, brief pop-ups and high-flying fighters; each B-2 comes in on its own heading with stealth fighters ahead", and a language model (Claude or another) turns it into an ordinary strike plan using only what the game can already express: packages, roles, routes, timed waypoints, H-hour, release points, decoy profiles, jamming windows.
  - The plan opens in the normal planning view and timeline. The player reviews, edits by hand and approves it; nothing runs until then. The AI never gives orders to units directly.
  - Only the approved plan goes into the command log, not the AI's wording, so runs stay repeatable.
  - Every manual control stays; the AI is a faster way to fill them in.
  - Needs: step 4b (strike planning) finished first. The game is a public page, so it cannot hold an API key: the player would paste their own, or a small server would be needed. Decide when it is built.

## Open questions

- Allied forces to include beyond the US (Japan, Australia, others) and their basing.
- Which era the Taiwan scenario is set in (present day, or a few years ahead).
- Starting conditions: warning time, where forces are at the start, political limits (e.g. strikes on the mainland allowed or not).
