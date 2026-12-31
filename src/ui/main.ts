import './style.css';
import { firstWatch } from '../sim/commander';
import scenarioJson from '../../data/scenarios/first-watch.json';
import { TimeControl } from '../sim/clock';
import { checkSheet } from '../sim/datasheet';
import { type LatLon, bearing, distance } from '../sim/geo';
import { FOOT, KNOT } from '../sim/measure';
import type { PlanOrder } from '../sim/missions/types';
import type { Order } from '../sim/orders';
import type { Contact } from '../sim/picture';
import { cannotRefuel } from '../sim/refuel';
import { GridTerrain } from '../sim/terrain';
import { emissionStates } from '../sim/unit';
import { type Scenario, World, formatCourse } from '../sim/world';
import { loadMap } from './basemap';
import { LOCAL_OFFSET, formatDate, formatNm, formatPosition, formatTime, whole } from './format';
import { attachMapInput } from './input';
import { drawOverlay, shownPosition } from './overlay';
import { Planner } from './planner';
import { ContactList, EventLog, UnitList, UnitPanel } from './panel';
import { offset } from './times';
import { type Point, View } from './view';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function start(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const scenario = scenarioJson as unknown as Scenario, side = scenario.playerSide;
  const sheets = Object.values(import.meta.glob('../../data/units/*.json', { eager: true, import: 'default' })).map(checkSheet);
  const { terrain, base } = await loadMap(`${import.meta.env.BASE_URL}map/`, (m) => new GridTerrain(m.grids));
  const world = new World({ commander: firstWatch, seed: Number(params.get('seed')) || 1, scenario, sheets, terrain });
  const time = new TimeControl(world, side);

  const mapBox = $('map'), baseCanvas = $<HTMLCanvasElement>('base'), topCanvas = $<HTMLCanvasElement>('overlay');
  const baseCtx = baseCanvas.getContext('2d')!, topCtx = topCanvas.getContext('2d')!;
  const view = new View(base.manifest.grids[0]!.bounds);
  let ratio = 1, baseStale = true, selected: string | null = null, symbols = false;
  let contact: number | null = null, contacts: Contact[] = [], contactsAt = -1;
  let plot: LatLon[] | null = null, cursor: Point | null = null;

  const truthBeside = params.has('truth') ? side : null; // testing only

  /** The player's screen shows the player's own units, and everyone else only as contacts. */
  const mine = () => world.units.filter((u) => u.side === side);
  const chosen = () => mine().find((u) => u.id === selected);

  const order = (o: Order) => { if (selected) world.issue({ side, unitId: selected, order: o }); };
  const select = (id: string | null) => { if (id !== selected) { selected = id; setPlot(null); } };
  const centre = (id: string) => { const u = world.unit(id); if (u) { view.centre(u.pos); baseStale = true; } };
  const setPlot = (p: LatLon[] | null) => { if (p) planner.draw(null); plot = p; $('plotting').hidden = !p; };
  const beginPlot = () => { if (chosen()?.status === 'active') setPlot([]); };
  const finishPlot = () => { if (plot?.length) order({ type: 'route', points: plot }); setPlot(null); };
  const fit = () => { view.fit(); baseStale = true; };
  const pickContact = (id: number) => { contact = contact === id ? null : id; };
  const showContact = (id: number) => {
    const c = contacts.find((x) => x.id === id), at = c?.estimate?.pos ?? c?.lines[0]?.from;
    contact = id;
    if (at) { view.centre(at); baseStale = true; }
  };
  const toggle = {
    radar: () => { const u = chosen(); if (u) order({ type: 'radar', mode: u.sensors.radar === 'full' ? (emissionStates(world.performance(u)).includes('navigation') ? 'navigation' : 'off') : 'full' }); },
    activeSonar: () => { const u = chosen(); if (u && u.domain !== 'air') order({ type: 'activeSonar', on: !u.sensors?.pinging }); },
    snorkel: () => { const u = chosen(); if (u?.domain === 'subsurface') order({ type: 'snorkel', on: !u.snorkelling }); },
    ais: () => { const u = chosen(); if (u?.domain === 'surface') order({ type: 'ais', on: !u.sensors.ais }); },
    towedArray: () => { const u = chosen(), a = u?.sensors?.array; if (u && u.domain !== 'air') order({ type: 'towedArray', out: a === 'stowed' || a === 'recovering' }); },
  };
  const issue = (plan: PlanOrder) => { world.issue({ side, plan }); };
  const openPlan = (ids: string[]) => { setPlot(null); planner.open(ids); };
  const group = (ids: string[]) => {
    const jets = ids.every((id) => world.unit(id)?.domain === 'air'), n = world.missions.groups.filter((g) => g.side === side).length + 1;
    issue({ type: 'group', name: `${jets ? 'Flight' : 'Group'} ${n}`, unitIds: ids });
  };
  const refuel = () => {
    const u = chosen();
    if (u?.status !== 'active' || u.domain !== 'air') return;
    const usable = mine().filter((t) => t.status === 'active' && t.nav.kind !== 'land' && cannotRefuel(u, t, (x) => world.performance(x)) === null).sort((a, b) => distance(u.pos, a.pos) - distance(u.pos, b.pos));
    // With none in the air, asking anyway puts the reason in the log.
    order({ type: 'refuel', tankerId: usable[0]?.id ?? mine().find((t) => world.performance(t).tanker && t !== u)?.id ?? '' });
  };
  const actions = { refuel, plan: openPlan, group, issue, order, plot: beginPlot, centre, select, toggle, pickContact, showContact };

  const panel = new UnitPanel($('panel'), world, actions), list = new UnitList($('units'), world, side, actions), contactList = new ContactList($('contacts'), world, actions);
  const planner = new Planner($('planner'), $('drawing'), world, side, (ids) => { if (ids[0]) select(ids[0]); });
  const log = new EventLog($('log'), $('alerts'), world, side, actions);

  new ResizeObserver(() => {
    const first = view.width === 1;
    ratio = window.devicePixelRatio || 1;
    view.width = mapBox.clientWidth; view.height = mapBox.clientHeight;
    for (const c of [baseCanvas, topCanvas]) { c.width = Math.round(view.width * ratio); c.height = Math.round(view.height * ratio); }
    if (first) { view.fit(); view.scale *= 2.2; view.centre({ lat: 25.2, lon: 124.4 }); }
    baseStale = true;
  }).observe(mapBox);

  const unitAt = (p: Point): string | null => {
    const near = mine().filter((u) => u.status !== 'landed').map((u) => { const s = view.toScreen(shownPosition(u, time.pending)); return { id: u.id, d: Math.hypot(s.x - p.x, s.y - p.y) }; })
      .filter((u) => u.d < 28).sort((a, b) => a.d - b.d);
    if (!near.length) return null;
    const i = near.findIndex((u) => u.id === selected); // clicking again on a stack picks the next one
    return near[(i + 1) % near.length]!.id;
  };

  const contactAt = (p: Point): number | null => contacts
    .flatMap((c) => { if (!c.estimate) return []; const s = view.toScreen(c.estimate.pos); return [{ id: c.id, d: Math.hypot(s.x - p.x, s.y - p.y) }]; })
    .filter((c) => c.d < 22).sort((a, b) => a.d - b.d)[0]?.id ?? null;

  attachMapInput(topCanvas, view, {
    steer(p) { setPlot(null); order({ type: 'steer', toward: view.toMap(p) }); },
    click(p) {
      if (planner.drawing) { planner.click(view.toMap(p), unitAt(p), contacts.find((c) => c.id === contactAt(p))); return; }
      if (plot) plot.push(view.toMap(p)); else { const id = unitAt(p), c = contactAt(p); if (id) select(id); else contact = c; }
    },
    doubleClick(p) {
      if (planner.drawing) { planner.undo(); planner.draw(null); return; } // the pair's second click added the same point again
      if (!plot) { const id = unitAt(p); if (id) centre(id); return; }
      plot.pop(); // the second click of the pair added the same point again
      finishPlot();
    },
    move(p) { cursor = p; },
    changed() { baseStale = true; },
  });

  $('pause').onclick = () => { time.paused = !time.paused; };
  $('slower').onclick = () => time.slower();
  $('faster').onclick = () => time.faster();
  $('fit').onclick = fit;
  $('symbols').onclick = () => { symbols = !symbols; };
  $('help-button').onclick = () => { $('help').hidden = !$('help').hidden; };
  $('plot-done').onclick = finishPlot;
  $('plot-undo').onclick = () => { plot?.pop(); };
  $('plot-cancel').onclick = () => setPlot(null);
  $('draw-done').onclick = () => planner.draw(null);
  $('draw-undo').onclick = () => planner.undo();
  $('plan').onclick = () => { if (planner.draft) planner.close(); else openPlan(list.picked.size ? [...list.picked] : world.missions.groups.find((g) => g.unitIds.includes(selected ?? ''))?.unitIds ?? (selected ? [selected] : [])); };
  // Give the keyboard back to the map after a button press, so Space always means pause.
  document.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('button')) topCanvas.focus({ preventScroll: true }); });

  const nudge = (kind: 'course' | 'speed' | 'altitude', by: number) => {
    const u = chosen();
    if (!u) return;
    if (kind === 'course') order({ type: 'course', course: Math.round(u.nav.kind === 'course' ? u.nav.course : u.course) + by });
    if (kind === 'speed') order({ type: 'speed', speed: Math.max(0, Math.round(u.orderedSpeed / KNOT) + by) * KNOT });
    if (kind === 'altitude' && u.domain === 'air') order({ type: 'altitude', altitude: u.orderedAltitude + by * FOOT });
    if (kind === 'altitude' && u.domain === 'subsurface') order({ type: 'depth', depth: -u.orderedAltitude - Math.sign(by) * 10 });
  };
  const runAt = (rate: number) => () => { time.rate = rate; time.paused = false; };
  const KEYS: Record<string, (e: KeyboardEvent) => void> = {
    ' ': () => { time.paused = !time.paused; },
    '+': () => time.faster(), '=': () => time.faster(), '-': () => time.slower(), '_': () => time.slower(),
    ArrowLeft: (e) => nudge('course', e.shiftKey ? -1 : -5), ArrowRight: (e) => nudge('course', e.shiftKey ? 1 : 5),
    ArrowUp: () => nudge('speed', chosen()?.domain === 'air' ? 10 : 1), ArrowDown: () => nudge('speed', chosen()?.domain === 'air' ? -10 : -1),
    PageUp: () => nudge('altitude', 1000), PageDown: () => nudge('altitude', -1000),
    Tab: () => { const all = mine(); select(all[(all.findIndex((u) => u.id === selected) + 1) % all.length]!.id); },
    '1': runAt(1), '2': runAt(60), '3': runAt(600), '4': runAt(3600), // as SUBSIM's 1-4
    Enter: () => { if (planner.drawing) planner.draw(null); else finishPlot(); },
    Escape: () => { if (planner.drawing) planner.draw(null); else if (plot) setPlot(null); else planner.close(); },
    Backspace: () => { if (planner.drawing) planner.undo(); else plot?.pop(); },
    p: () => $('plan').click(), j: () => { if (selected) issue({ type: 'resume', unitId: selected }); },
    r: beginPlot, x: () => order({ type: 'stop' }), c: () => { if (selected) centre(selected); },
    e: toggle.radar, a: toggle.activeSonar, i: toggle.ais, t: toggle.towedArray, s: toggle.snorkel, l: () => { if (chosen()?.domain === 'air') order({ type: 'land' }); },
    f: refuel,
    m: () => { symbols = !symbols; }, h: () => { $('help').hidden = !$('help').hidden; }, '0': fit,
  };
  window.addEventListener('keydown', (e) => {
    if(document.querySelector('dialog[open]'))return;
    const t = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || t instanceof HTMLInputElement || t instanceof HTMLSelectElement) return;
    if (e.key === 'Tab' && t !== topCanvas && t !== document.body) return; // leave normal tabbing alone inside the panels
    if ((e.key === 'Enter' || e.key === ' ') && t.closest('button, summary')) return;
    const f = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (f) { e.preventDefault(); f(e); }
  });

  const text = (id: string, s: string) => { const e = $(id); if (e.textContent !== s) e.textContent = s; };
  text('credits', 'Map: Natural Earth, NOAA ETOPO1, USGS');
  $('credits').title = base.manifest.credits.join('\n');

  $('truth').hidden = truthBeside === null;
  select(mine()[0]?.id ?? null);
  let last = performance.now();
  const frame = (now: number) => {
    time.advance(Math.min(0.1, (now - last) / 1000));
    last = now;
    if (baseStale) { base.draw(baseCtx, view, ratio); baseStale = false; }
    const at = cursor && view.toMap(cursor), u = chosen(), since = Math.min(World.STEP, time.pending);
    if (contactsAt !== world.tick) { contacts = world.contacts(side); contactsAt = world.tick; }
    drawOverlay(topCtx, { world, view, units: mine(), selected, symbols, contacts, contact, truthBeside, since, plot, cursor: at, planner }, ratio);
    panel.update(u); list.update(mine(), selected); contactList.update(contacts, contact, u); log.update(); planner.update(contacts);
    topCanvas.classList.toggle('plotting', !!plot || !!planner.drawing);

    const ms = world.startMs + world.time * 1000;
    text('utc', `${formatDate(ms)}  ${formatTime(ms)} UTC`);
    text('local', `${formatTime(ms + LOCAL_OFFSET, false)} Taiwan`);
    const h = world.missions.hHour[side] ?? null;
    text('hhour', h === null ? '' : `H-hour ${formatTime(world.startMs + h * 1000, false)}, now H${offset(world.time - h - ((world.time - h) % 60))}`);
    text('rate', `${time.rate}×`);
    text('pause', time.paused ? 'Run' : 'Pause');
    text('symbols', symbols ? 'Silhouettes' : 'Map symbols');
    document.body.classList.toggle('paused', time.paused);
    if (at) {
      const e = terrain.elevation(at);
      text('cursor', `${formatPosition(at)}  ${e === null ? 'not mapped' : e < 0 ? `${whole(-e)} m deep` : `land, ${whole(e)} m`}`);
      text('range', u ? `${formatNm(distance(u.pos, at))} at ${formatCourse(bearing(u.pos, at))} from ${u.name}` : '');
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  if (params.has('debug')) Object.assign(window, { battlesim: { world, time, view } }); // for automated browser checks
}

start().catch((e: unknown) => {
  console.error(e);
  $('alerts').textContent = `BATTLESIM could not start: ${e instanceof Error ? e.message : String(e)}`;
});
