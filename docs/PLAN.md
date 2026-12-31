# BATTLESIM: the full plan

This is the whole goal of the project, copied from the owner's doc "Theatre milsim: feature and physics breakdown" (28 Dec 2026). Most of it will not be in the first version. It is here so that every part built now fits the final game: build each piece so the later pieces can be added to it, not bolted on.

`CLAUDE.md` holds the decisions and the current build order. `docs/BUILD_GUIDE.md` says what each build step contains. If this plan and `CLAUDE.md` disagree, `CLAUDE.md` wins (it is newer).

## Summary

You command one side's sea, air and land forces against an AI commander, in historical or custom conflicts anywhere on Earth. Every domain runs on physics as detailed as SUBSIM's: what a unit can see, reach and hit comes from sound, radar, terrain, weather and fuel, never from dice alone.

The game works at two levels:

- **Commander level (default):** you give missions to groups and see reports, with their delays, errors and gaps.
- **Unit level:** at a key moment you take direct command of any one unit, SUBSIM-style. Everything else keeps following your orders under AI control.

The same physics runs the AI. Its commanders and units act only on what their own sensors and reports actually give them, exactly as you do.

## The shared world

One continuous, real map underlies every domain, so a mountain blocks radar, a river slows tanks and a storm grounds aircraft in the same place at the same time.

- **Geography:** real elevation and sea floor, coastlines, rivers, roads, rail, bridges, ports, airfields and cities. Land cover (forest, urban, open, marsh, desert, snow) changes movement speed, line of sight and cover.
- **Ocean:** SUBSIM's model by region and season: layer depth, sound speed, convergence zones, sea state, ice.
- **Weather:** fronts that move over hours and days, with cloud base, rain, wind, visibility and temperature. Weather limits flying, degrades radar, infrared and eyesight, turns ground to mud and raises sea state.
- **Time:** day and night, moon phase and seasons. Dawn and dusk matter for optical sensors and air operations.
- **Curvature of the Earth:** sets radar and line-of-sight horizons. Mast height and aircraft altitude push them out, which is why low-flying aircraft and sea-skimming missiles are hard to see.
- **Scale:** from one strait to a whole ocean theatre, with SUBSIM-style time compression that slows automatically when something needs you.

## Sensors and fog of war

Every sensor in every domain uses one detection rule, the same one SUBSIM uses for sonar: signal strength at the source, minus loss along the path, against background noise, adjusted for the sensor's quality. Detection is a chance that falls off with range, not a fixed circle.

| Sensor | What decides detection | How targets avoid it |
| --- | --- | --- |
| Sonar (passive and active) | Sound paths, the layer, noise, target aspect | Quiet speed, the layer, pointing nose or tail |
| Radar | Horizon, radar cross-section by aspect, sea, ground and rain clutter | Terrain masking, flying low, stealth shaping, jamming |
| Radio and radar intercept (ESM) | Hearing an emitter: bearing only, at long range | Emission control |
| Infrared | Heat contrast, atmosphere, cloud | Cloud, smoke, cooling, flying high or low |
| Eyes and cameras | Daylight, weather, line of sight over terrain | Night, camouflage, smoke |
| Satellites | Orbit passes and revisit times; cloud blocks optical ones | Moving between passes |
| Recon units and observers | Line of sight, patrol coverage | Concealment, counter-recon |

What you see is a picture, not the truth:

- Contacts are tracks with an error area that shrinks with better data and grows with age, like SUBSIM's datum ellipse.
- Identification is uncertain until a sensor good enough to classify gets a look.
- Reports arrive late, and some are wrong. Decoys, jamming and false contacts exist.
- Combining sensors improves a fix: two bearings that cross, radar plus intercept, a satellite pass confirming a sonar track.

## Sea

The naval layer is SUBSIM grown outward: everything it models now, plus the ships, aircraft and operations around it.

- **Submarines:** all of SUBSIM: acoustics, target motion analysis, the layer, wire-guided torpedoes, decoys, masts, counter-detection and the enemy's search after a launch.
- **Surface ships:** radar and intercept receivers, hull, towed and variable-depth sonar, missile defence limited by fire channels and magazine size, damage control, and the trade-off between speed, noise and fuel.
- **Carrier operations:** launch and recovery cycles, deck space, wind over the deck and sea-state limits, so a carrier's real striking power depends on weather and tempo.
- **Amphibious operations:** landing craft, beach gradients, tides and surf.
- **Mines:** laying, influence types (pressure, magnetic, acoustic), hunting and sweeping, cleared channels.
- **Replenishment at sea:** fuel and weapons transferred alongside, slowly and vulnerably.
- **Maritime patrol aircraft and sonobuoys:** shared with the air layer.
- **Merchant and neutral shipping:** clutter for sensors, cover for submarines, and rules-of-engagement problems.

## Air

Air power in the game is limited by fuel, airfields, weather and enemy radar, not just by how many aircraft you own.

- **Flight and energy:** speed, altitude, climb and turn performance. Fuel burn depends on altitude, speed and the drag of what is carried, so range shrinks with heavy loads and low-level flying.
- **Tankers:** refuelling tracks, rendezvous timing and how much fuel can be passed. They extend reach but are high-value targets.
- **Sortie generation:** runways, shelters, fuel and weapons stocks, turnaround time, maintenance and crew fatigue decide how many aircraft can actually fly each day.
- **Air defence:** surface-to-air missiles with real engagement envelopes (minimum and maximum height and range), radar horizons and limited fire channels. A missile's reach depends on its launch height and speed and on how hard the target turns.
- **Air combat:** decided mostly by who detects first, airborne early warning, missile energy and countermeasures (chaff, flares, jamming). At unit level you steer, set altitude and speed and choose when to fire, in keeping with the 2D style.
- **Strike planning:** escorts, jamming, suppression of air defences, decoys and timing several attackers to arrive together.
- **Bombers and cruise missiles:** routes planned around radar coverage, terrain-following at low level, long transit times.
- **Helicopters and drones:** low-level, transport, attack and anti-submarine roles; drone endurance and datalink range.
- **Weather limits:** cloud ceiling, icing, crosswinds and whether each aircraft can work at night.

## Land

Ground forces are modelled as formations down to battalion or company, the level you take command of, moving over real terrain.

- **Movement:** road and off-road speeds by terrain and vehicle; mud, snow and sand; river crossings and bridges with weight limits that can be blown; road congestion; fuel use.
- **Line of sight:** from real elevation, so ridges hide units, high ground sees far and ambushes are possible.
- **Direct fire:** range and accuracy, armour against penetration by angle (front, side, rear), cover and concealment.
- **Indirect fire:** artillery and rockets with ranges and flight times. Firing gives away the guns' position to counter-battery radar, much like a torpedo launch in SUBSIM, so shoot-and-move matters.
- **Engineers:** obstacles, minefields, bridging and fortifications, with units digging in deeper the longer they stay.
- **Ground air defence:** short- and medium-range systems protecting units and key sites.
- **Condition:** morale, fatigue, suppression under fire, readiness, casualties and replacements.
- **Urban and complex terrain:** slows movement, cuts sight lines, and brings civilians and rules of engagement into play.
- **Recon and special forces:** finding the enemy before contact.

## Weapons and damage

A hit comes out of the physics of each shot, not a fixed percentage, and damage hits specific systems rather than a single health bar.

- **Every weapon** has a reach that depends on launch conditions, a speed and flight time, a guidance type (unguided, radar, infrared, satellite, wire, acoustic), a seeker with a field of view and known ways to fool it, launch limits and a failure rate.
- **Chance of a hit** follows from target angle and movement, countermeasures, weather, and whether the seeker can see the target at all.
- **Ships and submarines:** compartments and systems, flooding and fire, damage control and repair; a ship can be put out of action long before it sinks.
- **Aircraft:** damage to engines, sensors and controls; crews can eject and be rescued or captured.
- **Ground units:** mobility, firepower and crew damage on vehicles; casualties in infantry.
- **Bases:** cratered runways, burning fuel stores and damaged piers, each with a repair time.
- **Magazines are finite:** a defender with 32 interceptors facing 40 incoming missiles has a real problem, and a fleet out of interceptors must withdraw to reload.

## Weapons selection and management

Every weapon fired is gone until it is replaced, so choosing what to carry, what to fire and what to save is a central decision, above all at sea and in the air.

**Choosing loadouts**

- **Aircraft:** you pick the load for each mission from what the base has in stock. Heavier loads and more drag cut range, so a strike carries fewer weapons or needs a tanker. Stand-off missiles keep the aircraft safe but are scarce and expensive; shorter-range bombs are plentiful but take the aircraft into air defences.
- **Ships:** missile cells are shared between air defence, anti-ship, land-attack and anti-submarine weapons. How you fill them before sailing decides what the ship can do for the whole deployment.
- **Submarines:** the split between torpedoes and missiles in the torpedo room, and which tubes are loaded with what, as SUBSIM does now.

**Choosing what to fire**

- **Matching weapon to target:** a long-range interceptor on a cheap drone wastes a round you may need for a missile later. The game shows each option's chance of success and what it costs your stocks.
- **Salvo size:** how many to fire at once against defences that can stop some of them. Too few and the target survives; too many and the next fight starts short.
- **Fire doctrine:** fire one and watch the result, or fire two at once for a better chance with more rounds used.
- **Holding fire:** saving weapons for the target that matters, at the risk of losing the platform first.

**Depletion and resupply**

- **Magazines run down:** every unit tracks rounds by type. A destroyer out of interceptors must leave the fight.
- **Reloading takes time and place:** missile cells generally reload only in port or from a supply ship in calm sea; airfields need weapons delivered; torpedo tubes take minutes to reload.
- **Theatre stocks:** each side has a limited national stock per weapon type, delivered to the front by the supply system. Precision weapons run out first in a long war.
- **Production:** in long campaigns, new weapons arrive at realistic, slow rates.

**Attrition**

- **Platforms:** ships, aircraft, submarines and vehicles lost or damaged are gone or under repair for days or weeks. Trained crews are lost with them.
- **Weapons:** rounds spent on misses, decoys and false targets count against stocks just like hits.
- **Tracked over the campaign:** a running tally per side of platforms, crews and weapons by type, so you can see who is winning the exchange, not just the battle.

The AI manages its own weapons by the same rules: it can run short, waste rounds on decoys, or hold back for a bigger target.

## Command, communications and electronic warfare

Orders and information travel through a network that takes time, has limited range and can be jammed or cut, so a commander never acts instantly on perfect knowledge.

- **Order delay:** transmission time, staff planning time and unit reaction time. Prepared plans run faster than improvised ones.
- **Communications:** radio range set by terrain and the horizon, satellite links, long-range HF, and datalinks that share tracks between units. Submarines can only receive at depth slowly and must come up to transmit, as in SUBSIM.
- **Jamming:** weakens radar and radio by power and distance, with a burn-through range inside which the target still shows. Transmitting, jamming included, gives away your bearing.
- **Emission control:** choosing when radars and radios are on, trading awareness against being found.
- **Rules of engagement:** weapons free, tight or hold; neutral ships and aircraft; limits on striking certain areas.
- **Headquarters:** losing one slows and disorganises the units under it.
- **Space and cyber, simplified:** satellite coverage gaps, satellite navigation degraded in an area, network outages.

## Logistics

Forces run on fuel, ammunition and spare parts, and the routes that carry them are targets, so supply often decides a campaign more than combat does.

- **Supply flow:** from depots by road, rail, sea and air, limited by the capacity of ports, airfields and routes.
- **Convoys and supply ships:** real units that can be found and attacked, which gives submarines and strike aircraft a second war to fight.
- **Out of supply:** units slow, stop firing, lose morale and break down.
- **Distance:** long supply lines across an ocean are slow and exposed; nearby bases matter.
- **Repair and reinforcement:** damaged ships return to port, aircraft are repaired, and in long campaigns new units arrive at realistic rates.

## AI commanders

The AI plays by the same information rules as you, so it gets fooled, loses contact and makes mistakes, and it is hard because of doctrine and good use of information, not because it cheats.

- **Same picture rules:** it works from its own tracks, with their errors, delays and gaps, as SUBSIM's enemy fleet does with its datum.
- **Layers:** a theatre AI sets objectives, group AIs plan operations, and unit AIs carry them out. Units you hand orders to use the same unit AI, following your missions.
- **Doctrine by nation and era:** how each side uses submarines, aircraft and artillery, and how much risk it accepts.
- **Adapting:** it reacts to what it detects, searches where you were last seen, and can be deceived by feints, decoys and radio silence.
- **Difficulty:** set through its doctrine, aggressiveness and starting intelligence, never by giving it knowledge it could not have.

## The player

You plan and give missions at commander level, and step into any single unit when it matters.

- **Missions:** patrol an area, strike a target, escort, defend, transit, hold, search. Each comes with limits you set: speed, emission control, rules of engagement and timing.
- **Take command:** select a unit and run it directly with its full controls, SUBSIM for a submarine, the equivalent for a ship, aircraft or battalion. Time compression slows while you do.
- **Alerts:** triage of what needs your attention now, instead of every event at once.
- **Planning tools:** range rings, enemy threat envelopes, fuel and time calculators, and timing for coordinated strikes.
- **After-action review:** your picture against the truth over time, as SUBSIM's mission review does.
- **Saves:** deterministic, so a mission resumes or replays exactly. (Not in the first version: see `CLAUDE.md`.)

## Platform data and variation

Every aircraft, ship, submarine, vehicle, weapon and sensor type has its own detailed data sheet, so two fighters or two frigates never behave the same just because they share a role.

| Asset type | What each data sheet holds |
| --- | --- |
| Aircraft | Radar cross-section by aspect, infrared signature, internal and external fuel, payload weight and hardpoints, combat radius by load and flight profile, speed, ceiling, climb and turn rates, radar and sensor fit, countermeasures, crew, turnaround time, night and weather capability |
| Surface ships | Radar cross-section, noise by speed, speed and endurance, fuel, missile cells by type, guns, close-in defences, fire channels, sonars, radars, helicopters carried, damage-control capacity, crew |
| Submarines | Noise by speed and depth, test depth, top and quiet speeds, endurance (battery, AIP or nuclear), tubes and weapon load, sonar suite, masts |
| Ground vehicles | Armour by facing, weapons and their reach, speeds on and off road, fuel and range, weight (for bridges), crew, sensors, night capability |
| Weapons | Reach by launch conditions, speed, guidance and seeker, warhead, countermeasure resistance, reliability, launch limits, cost and stock |
| Sensors | Range against a reference target, frequency band, field of view, resolution, resistance to jamming |

Variation beyond the type:

- **Variants and upgrades:** blocks, flights and refits change sensors, weapons and signatures, so an early and a late version of the same aircraft or ship differ.
- **Configuration:** what is carried changes performance. External weapons and fuel tanks raise an aircraft's radar cross-section and drag and cut its range.
- **Condition:** maintenance state, wear, damage and fuel and weapons remaining, unit by unit.
- **Crew quality:** training and experience affect reaction time, accuracy, and how well sensors are used.
- **Environment:** heat, altitude, sea state and weather change engine, flight and sensor performance.

Modern figures come from public sources and are estimates with uncertainty. The game stores each as a likely value with a range, and can draw within that range so no one can be sure of the exact performance.

## Scenarios, data and the limits of realism

Scenarios come in two kinds, both built from the same data on each nation's forces.

- **Historical:** WW2, Korea, Vietnam, the Falklands and others, with period equipment, doctrine and technology limits (no satellite navigation in 1944, early radar, unguided bombs).
- **Custom:** choose the nations, their forces, the location and starting conditions, including political limits such as which targets are off-limits.
- **Scenario editor:** for building and sharing your own.
- **Force data:** orders of battle and equipment performance from public sources.

The limits:

- Real performance of modern weapons and sensors is largely classified, so modern figures are open-source estimates, labelled as such.
- Very large forces are grouped into formations, with detail where you take command.
- Politics, economics and production are simplified.
- A modern scenario's outcome shows how the model plays out, not a prediction of a real war.
