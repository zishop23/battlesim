import {weapons,reach} from '../sim/combat';
import type { Level, SimEvent } from '../sim/events';
import type { Figure } from '../sim/datasheet';
import { cavitationSpeed, depthOf, submarineNoise } from '../sim/movement/subsurface';
import { bearing, distance } from '../sim/geo';
import type { Contact } from '../sim/picture';
import { FOOT, KNOT, NM, POUND } from '../sim/measure';
import { atmosphere } from '../sim/atmosphere';
import type { Order } from '../sim/orders';
import { pointName } from '../sim/missions/plan';
import { type PlanOrder, resolveTime } from '../sim/missions/types';
import { EMISSIONS, type EmissionState, type Unit, emissionState, emissionStates } from '../sim/unit';
import { type World, formatCourse } from '../sim/world';
import { CONTACT_COLOUR, contactName } from './contacts';
import { el, setText } from './dom';
import { formatDuration, formatNm, formatPosition, formatTime, whole } from './format';

export interface PanelActions {
  toggle: { snorkel(): void; radar(): void; activeSonar(): void; ais(): void; towedArray(): void };
  /** Open the planner for these units; make them a group. */
  /** Send the selected aircraft to the nearest tanker it can use. */
  refuel(): void;
  plan(unitIds: string[]): void; group(unitIds: string[]): void;
  issue(plan: PlanOrder): void;
  order(o: Order): void; plot(): void; centre(id: string): void; select(id: string): void; showContact(id: number): void; pickContact(id: number): void;
}

function routeToGo(u: Unit): number {
  if (u.nav.kind !== 'route') return 0;
  let d = 0, from = u.pos;
  for (const p of u.nav.points.slice(u.nav.next)) { d += distance(from, p); from = p; }
  return d;
}

const ABOARD = { waiting: 'Waiting to be refuelled', servicing: 'Being refuelled', ready: 'Ready to launch', launching: 'Taking off' } as const;

function describeOrder(u: Unit, world: World): string {
  if (u.status === 'lost') return 'Lost';
  switch (u.nav.kind) {
    case 'none': return u.orderedSpeed > 0 ? 'Keep heading' : u.speed > 0 ? 'No orders: stopping' : 'No orders: stopped';
    case 'course': return `Steer ${formatCourse(u.nav.course)}`;
    case 'hold': return 'Circling here';
    case 'land': return `Going to land at ${world.unit(u.nav.baseId)?.name}`;
    case 'station': return 'Keeping station';
    case 'refuel': {
      const name = world.unit(u.nav.tankerId)?.name;
      return u.nav.state === 'joining' ? `Going to refuel from ${name}` : u.nav.state === 'waiting' ? `Beside ${name}, waiting to refuel` : u.nav.taken > 0 ? `Refuelling from ${name}: ${whole(u.nav.taken / POUND)} lb taken` : `Hooking up to ${name}`;
    }
    case 'route': {
      const d = routeToGo(u), n = u.nav.points.length;
      return `Waypoint ${u.nav.next + 1} of ${n}: ${formatNm(d)} to go, ${formatDuration(d / Math.max(u.speed, u.orderedSpeed * 0.5))}`;
    }
  }
}

/** What the unit's mission is doing now, or null when it has none. */
function describeMission(u: Unit, world: World): string | null {
  const at = world.missions.of(u.id);
  if (!at) return null;
  const { mission: m, member } = at, hour = world.missions.hHour[m.side] ?? null, clock = (t: number) => formatTime(world.startMs + t * 1000, false);
  if (m.status === 'waiting') { const t = resolveTime(m.spec.start, hour); return `${m.name}: starts ${t === null ? 'when H-hour is set' : clock(t)}`; }
  if (member.state === 'steered') return `${m.name}: you are steering`;
  if (member.state === 'returning') return `${m.name}: going back`;
  if (m.serving) { const t = resolveTime(m.spec.finish, hour); return `${m.name}: on station${t === null ? '' : ` until ${clock(t)}`}`; }
  if (m.refuelling) return `${m.name}: refuelling`;
  if (!m.path.length) return `${m.name}: with ${world.unit(m.spec.escortId!)?.name}`;
  if (world.missions.leader(m)?.unit !== u) return `${m.name}: with ${world.missions.leader(m)?.unit.name}`;
  const p = m.path[m.next]!, t = resolveTime(p.time, hour);
  return `${m.name}: ${m.holding ? 'waiting to go' : 'on the way'} to ${pointName(p, m.next)}${t === null ? '' : `, due ${clock(t)}`}`;
}

/** The selected unit: readings, orders and buttons. Rebuilt when the selection changes, refreshed every frame. */
export class UnitPanel {
  private shown: string | null = null;
  private refreshers: ((u: Unit) => void)[] = [];

  constructor(private root: HTMLElement, private world: World, private act: PanelActions) {}

  update(u: Unit | undefined): void {
    const key = u ? `${u.id} ${u.status}` : null;
    if (key !== this.shown) { this.shown = key; this.build(u); }
    if (u) for (const r of this.refreshers) r(u);
  }

  private build(u: Unit | undefined): void {
    this.root.replaceChildren(); this.refreshers = [];
    if (!u) { this.root.append(el('p', 'quiet', 'Click a unit on the map to give it orders.')); return; }
    const perf = this.world.performance(u), air = u.domain === 'air', sub = u.domain === 'subsurface', battery = sub && perf.get('chargeRate') > 0, lost = u.status === 'lost';
    this.root.append(el('h2', '', u.name), el('p', 'quiet', perf.sheet.name));

    if (u.domain === 'land') { this.root.append(this.aircraftHere(u)); return; }
    if (u.status === 'landed') { this.root.append(this.armament(u)); this.onTheGround(u); return; }

    const table = el('table', 'readings');
    const row = (name: string, value: (u: Unit) => string) => {
      const tr = el('tr'), td = el('td');
      tr.append(el('th', '', name), td); table.append(tr);
      this.refreshers.push((x) => setText(td, value(x)));
    };
    row('Orders', (x) => describeOrder(x, this.world));
    row('Mission', (x) => describeMission(x, this.world) ?? 'None');
    row('Course', (x) => formatCourse(x.course));
    row('Speed', (x) => `${(x.speed / KNOT).toFixed(air ? 0 : 1)} kn${air ? `, Mach ${(x.speed / atmosphere(x.altitude).soundSpeed).toFixed(2)}` : ''}`);
    if (air) row('Altitude', (x) => `${whole(x.altitude / FOOT)} ft${Math.abs(x.verticalSpeed) > 0.5 ? `, ${x.verticalSpeed > 0 ? '+' : '−'}${whole(Math.abs(x.verticalSpeed) / FOOT * 60)} ft/min` : ''}`);
    if (sub) {
      row('Depth', (x) => `${whole(depthOf(x))} m${x.snorkelling ? ', snorkelling' : ''}`);
      row('Noise', (x) => {
        const db = submarineNoise(x, perf), over = db - perf.signatures.get('baseNoise'), cav = cavitationSpeed(perf, depthOf(x));
        return `${x.speed > cav ? 'Cavitating' : over < 4 ? 'Quiet' : over < 12 ? 'Moderate' : 'Loud'}, ${whole(db)} dB; cavitates above ${whole(cav / KNOT)} kn here`;
      });
    }
    if (!air) row(sub ? 'Sea floor' : 'Depth here', (x) => { const e = this.world.terrain.elevation(x.pos); return e === null ? 'not mapped' : `${whole(-e)} m`; });
    if (perf.tanker) row('Fuel passed', (x) => `${whole((x.given ?? 0) / POUND)} lb`);
    row('Position', (x) => formatPosition(x.pos));
    if (!air) row('Sea', (x) => { const l = this.world.env.layer(x.pos); return `State ${this.world.env.seaState}, sound layer ${l === null ? 'none' : `${whole(l)} m`}`; });
    this.root.append(table);

    if (!air && !battery && perf.at('fuelBurn', perf.get('maxSpeed')) === 0) this.root.append(el('p', 'quiet', 'Nuclear powered: no fuel limit'));
    else {
    const fuel = el('div', 'fuel'), bar = el('div', 'bar'), fill = el('i'), text = el('p');
    bar.append(fill); fuel.append(bar, text); this.root.append(fuel);
    this.refreshers.push((x) => {
      const part = x.fuel / perf.get('fuelCapacity'), low = part <= perf.get('fuelLowFraction');
      fill.style.width = `${part * 100}%`;
      fuel.classList.toggle('low', low);
      if (battery) {
        const hours = (n: number) => formatDuration(n / Math.abs(x.fuelFlow));
        setText(text, x.fuel <= 0 && x.fuelFlow >= 0 ? 'Battery flat: 2 kn at most. Snorkel to charge' : `Battery ${Math.round(x.fuel)}%${x.fuelFlow > 0 ? `, flat in ${hours(x.fuel)} at this rate` : x.fuel >= 99.9 ? '' : `, full in ${hours(100 - x.fuel)}`}`);
        return;
      }
      const amount = air ? `${whole(x.fuel / POUND)} lb` : `${whole(x.fuel / 1000)} t`;
      const time = x.fuel / x.fuelFlow;
      const left = x.fuelFlow > 0 ? `. At this rate: ${formatDuration(time)}${x.speed > 1 ? `, ${whole((time * x.speed) / NM)} nm` : ''}` : '';
      setText(text, x.fuel <= 0 ? 'Out of fuel' : `Fuel ${Math.round(part * 100)}%, ${amount}${left}`);
    });
    }
    if (lost) return;

    const orders = el('div', 'orders');
    const field = (name: string, unit: string, step: number, get: (u: Unit) => number, set: (n: number) => void) => {
      const lab = el('label', '', name), input = el('input'), wrap = el('span');
      input.type = 'text'; input.inputMode = 'numeric'; input.setAttribute('aria-label', `Ordered ${name.toLowerCase()}, ${unit}`);
      const nudge = (dir: number) => { const b = el('button', '', dir < 0 ? '−' : '+'); b.setAttribute('aria-label', `${name} ${dir < 0 ? 'down' : 'up'}`); b.onclick = () => { const now = this.current(); if (now) set(get(now) + dir * step); }; return b; };
      const give = () => {
        const n = Number(input.value.replace(/[,\s°]/g, ''));
        if (input.value.trim() && Number.isFinite(n) && dirty) set(n);
        dirty = false;
      };
      let dirty = false;
      input.oninput = () => { dirty = true; };
      input.onfocus = () => input.select();
      input.onblur = give;
      input.onkeydown = (e) => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { dirty = false; input.blur(); } };
      wrap.append(nudge(-1), input, nudge(1)); lab.append(wrap, el('small', '', unit)); orders.append(lab);
      this.refreshers.push((x) => { if (document.activeElement !== input) { const v = whole(get(x)); if (input.value !== v) input.value = v; } });
    };
    field('Course', '°', 5, (x) => Math.round(x.nav.kind === 'course' ? x.nav.course : x.course) % 360, (n) => this.act.order({ type: 'course', course: n }));
    field('Speed', 'kn', air ? 10 : 1, (x) => Math.round(x.orderedSpeed / KNOT), (n) => this.act.order({ type: 'speed', speed: Math.max(0, n) * KNOT }));
    if (air) field('Altitude', 'ft', 1000, (x) => Math.round(x.orderedAltitude / FOOT), (n) => this.act.order({ type: 'altitude', altitude: n * FOOT }));
    if (sub) field('Depth', 'm', 10, (x) => Math.round(-x.orderedAltitude), (n) => this.act.order({ type: 'depth', depth: n }));
    this.root.append(orders);

    const buttons = el('div', 'buttons');
    const button = (name: string, key: string, f: () => void) => { const b = el('button', '', name); b.title = key; b.onclick = f; buttons.append(b); };
    button('Plan mission', 'P', () => this.act.plan(this.world.missions.groups.find((g) => g.unitIds.includes(u.id))?.unitIds ?? [u.id]));
    button('Plot route', 'R', () => this.act.plot());
    button(air ? 'Circle here' : 'All stop', 'X', () => this.act.order({ type: 'stop' }));
    button('Centre', 'C', () => this.act.centre(u.id));
    const mission = el('div', 'buttons'), back = el('button', '', 'Back to mission'), drop = el('button', '', 'Cancel mission');
    back.title = 'J'; back.onclick = () => this.act.issue({ type: 'resume', unitId: u.id });
    drop.onclick = () => { const at = this.world.missions.of(u.id); if (at) this.act.issue({ type: 'cancel', missionId: at.mission.id }); };
    mission.append(back, drop);
    this.refreshers.push((x) => { const at = this.world.missions.of(x.id); mission.hidden = !at; back.hidden = at?.member.state !== 'steered' || at.mission.status !== 'running'; });
    if (air) {
      const land = el('button', '', 'Land'); land.title = 'L'; land.onclick = () => this.act.order({ type: 'land' }); buttons.append(land);
      this.refreshers.push((x) => { land.hidden = !x.homeId; if (x.homeId) setText(land, `Land at ${this.world.unit(x.homeId)?.name}`); });
    }
    if (perf.receiver) { const b = el('button', '', 'Refuel'); b.title = 'F: go to the nearest tanker in the air'; b.onclick = () => this.act.refuel(); buttons.append(b); }
    if (perf.base) this.root.append(this.aircraftHere(u));
    this.root.append(mission, buttons, this.standingOrders(u), this.armament(u), this.sensorSwitches(u));

    const more = el('details'), sheet = el('table', 'sheet');
    more.append(el('summary', '', 'Data sheet'), el('p', 'quiet', 'Public estimates. This run’s true figures lie somewhere in each range.'), sheet);
    const figures = (all: Record<string, Figure>) => { for (const [k, f] of Object.entries(all)) {
      const tr = el('tr'), name = k.replace(/([A-Z])/g, ' $1').toLowerCase();
      const n = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 4 });
      tr.title = f.source;
      tr.append(el('th', '', name[0]!.toUpperCase() + name.slice(1)), el('td', '', `${n(f.value)} ${f.unit}`), el('td', 'quiet', f.min === f.max ? '' : `${n(f.min)} to ${n(f.max)}`));
      sheet.append(tr);
    } };
    const heading = (name: string) => { const tr = el('tr'), th = el('th', 'part', name); th.colSpan = 3; tr.append(th); sheet.append(tr); };
    figures(perf.sheet.figures);
    heading('How it is detected');
    for (const [k, c] of Object.entries(perf.sheet.signatures.curves)) {
      const tr = el('tr'), name = k.replace(/([A-Z])/g, ' $1').toLowerCase(), ys = c.points.map((p) => p[1]), n = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 0 });
      tr.title = c.source;
      tr.append(el('th', '', name[0]!.toUpperCase() + name.slice(1)), el('td', '', `${n(Math.min(...ys))} to ${n(Math.max(...ys))} ${c.unit}`), el('td', 'quiet', c.xUnit === 'deg' ? 'by angle' : 'by speed'));
      sheet.append(tr);
    }
    figures(perf.sheet.signatures.figures);
    if (perf.sheet.tanker) { heading('As a tanker'); figures(perf.sheet.tanker.figures); }
    if (perf.sheet.receiver) { heading(`Taking fuel in the air (${perf.sheet.receiver.method === 'boom' ? 'from a boom' : 'by probe from a hose'})`); figures(perf.sheet.receiver.figures); }
    for (const s of perf.sheet.sensors) { heading(s.name); figures(s.figures); }
    this.root.append(more);
  }

  /** An aircraft at a base: what is happening to it, and sending it up. */
  private onTheGround(u: Unit): void {
    const state = el('p'), box = el('div', 'buttons'), go = el('button', '', 'Launch'), plan = el('button', '', 'Plan mission');
    go.onclick = () => this.act.order({ type: 'launch' }); plan.onclick = () => this.act.plan([u.id]);
    box.append(go, plan); this.root.append(state, box);
    this.refreshers.push((x) => {
      const a = x.aboard; if (!a) return;
      const wait = a.state === 'servicing' ? `, ready in ${formatDuration(Math.max(0, a.readyAt - this.world.time))}` : '';
      setText(state, `At ${this.world.unit(a.baseId)?.name}. ${ABOARD[a.state]}${wait}.`);
      go.disabled = a.state !== 'ready';
    });
  }

  /** The aircraft on a carrier's deck or an airfield. */
  private aircraftHere(base: Unit): HTMLElement {
    const box = el('div', 'aboard'); box.append(el('h3', '', 'Aircraft here'));
    const list = el('div', 'chips'); box.append(list);
    let built = '';
    this.refreshers.push(() => {
      const here = this.world.units.filter((x) => x.aboard?.baseId === base.id && x.side === base.side), key = here.map((x) => x.id + x.aboard!.state).join();
      if (key === built && list.childNodes.length) return;
      built = key;
      list.replaceChildren(...(here.length ? here.map((x) => { const b = el('button', '', `${x.name}: ${ABOARD[x.aboard!.state].toLowerCase()}`); b.onclick = () => this.act.select(x.id); return b; }) : [el('p', 'quiet', 'None.')]));
    });
    return box;
  }

  /** What it may do without asking, and what it may transmit. */
  private armament(u: Unit) {
    const box = el('details', 'armament'),
      title = el('summary', '', 'Weapons & damage'),
      inventory = el('p', 'quiet'),
      damage = el('p'),
      a = u.arms!,
      sim = this.world.combat;
    box.append(title, inventory, damage);
    const kits = sim.fit(u).loadouts;
    if (u.status === 'landed' && kits) {
      const load = el('select'),
        go = el('button', '', 'Rearm');
      load.ariaLabel = 'Aircraft loadout';
      for (const k of kits) load.add(new Option(k.name, k.id));
      load.value = a.kit;
      go.onclick = () => this.act.order({ type: 'load', kit: load.value });
      box.append(load, go);
      this.refreshers.push(() => {
        const stock = this.world.unit(u.aboard?.baseId ?? '')?.arms?.stock ?? {};
        const rack = a.bays.find((x) => x.id === 'pylons')!;
        const need = Object.entries(kits.find((k) => k.id === load.value)?.items ?? {});
        go.disabled =
          u.aboard?.state !== 'ready' || need.some(([id, n]) => n > (stock[id] ?? 0) + (rack.load[id] ?? 0));
        setText(
          inventory,
          'Loaded: ' +
            a.kit +
            ' · ' +
            Math.round(a.mass) +
            ' kg. ' +
            need.map(([id, n]) => id + ' × ' + n + ' (' + (stock[id] ?? 0) + ' in stock)').join(', '),
        );
      });
    } else if (u.status === 'active') {
      const target = el('select'),
        weapon = el('select'),
        count = el('input'),
        fire = el('button', '', 'Fire'),
        pair = el('select'),
        why = el('p', 'quiet');
      pair.add(new Option('Shoot one and look', 'one'));
      pair.add(new Option('Fire in pairs', 'two'));
      pair.value = a.pair ? 'two' : 'one';
      pair.onchange = () => this.act.order({ type: 'doctrine', pair: pair.value === 'two' });
      count.type = 'number';
      count.min = '1';
      count.max = '32';
      count.value = '1';
      count.ariaLabel = 'Salvo size';
      target.ariaLabel = 'Target track';
      weapon.ariaLabel = 'Weapon';
      pair.ariaLabel = 'Fire doctrine';
      fire.onclick = () =>
        this.act.order({
          type: 'fire',
          weapon: weapon.value,
          count: Number(count.value),
          track: Number(target.value),
        });
      box.append(pair, target, weapon, count, fire, why);
      for (const b of a.bays.filter((b) => b.kind === 'cells' && b.accepts && Object.keys(b.accepts).length > 1)) {
        const change = el('details'),
          from = el('select'),
          to = el('select'),
          swap = el('button', '', 'Exchange one cell');
        change.append(el('summary', '', b.name + ' · before sailing'), from, to, swap);
        for (const [id, pack] of Object.entries(b.accepts!)) {
          for (const select of [from, to]) select.add(new Option(weapons.get(id)!.shortName + ' × ' + pack, id));
        }
        from.ariaLabel = 'Unload cell';
        to.ariaLabel = 'Load cell';
        to.selectedIndex = 1;
        swap.onclick = () => this.act.order({ type: 'exchange', bay: b.id, from: from.value, to: to.value });
        this.refreshers.push(() => {
          change.hidden = this.world.tick !== 0;
          swap.disabled = from.value === to.value || (b.load[from.value] ?? 0) < b.accepts![from.value]!;
        });
        box.append(change);
      }
      const options = (select: HTMLSelectElement, items: [string, string][]) => {
        const key = JSON.stringify(items);
        if (key === select.dataset.key) return;
        select.dataset.key = key;
        const before = select.value;
        select.replaceChildren(...items.map(([k, v]) => new Option(v, k)));
        if (items.some(([k]) => k === before)) select.value = before;
      };
      this.refreshers.push(() => {
        if (!box.open) return;
        const contacts = sim.tracks(u.side).filter((c) => !c.lost && c.estimate && c.affiliation !== 'neutral');
        options(
          target,
          contacts.map((c) => [String(c.id), c.label + ' · ' + c.affiliation]),
        );
        const c = contacts.find((x) => x.id === Number(target.value));
        const n: Record<string, number> = {};
        for (const b of a.bays) for (const [id, num] of Object.entries(b.load)) n[id] = (n[id] ?? 0) + num;
        const tubes = a.bays.flatMap((b) => b.tubes);
        setText(
          inventory,
          (tubes.length
            ? tubes.filter((t) => t <= this.world.time).length + '/' + tubes.length + ' tubes ready · '
            : '') +
            Object.entries(n)
              .map(([k, v]) => weapons.get(k)!.shortName + ' × ' + v)
              .join(' · ') || 'No stores',
        );
        options(
          weapon,
          Object.keys(n)
            .filter((id) => c && weapons.get(id)!.targets.includes(c.domain) && weapons.get(id)!.kind !== 'gun')
            .map((id) => [id, weapons.get(id)!.shortName + ' × ' + n[id]]),
        );
        const w = weapons.get(weapon.value);
        const reason = !c ? 'No target with a fix' : !w ? 'No matching weapon' : sim.check(u, w, c);
        fire.disabled = !!reason || !count.validity.valid || !Number(count.value);
        setText(why, reason || (w ? 'Reach ' + (reach(w, u) / NM).toFixed(1) + ' nm' : ''));
      });
    }
    this.refreshers.push(() =>
      setText(
        damage,
        a.hits.length
          ? 'Hit: ' + a.hits.join(', ') + (a.fire ? ' · Fire' : '') + (a.water ? ' · Flooding' : '')
          : '',
      ),
    );
    return box;
  }

  private standingOrders(u: Unit): HTMLElement {
    const box = el('div', 'standing'), perf = this.world.performance(u);
    const pick = (name: string, title: string, options: [string, string][], get: (x: Unit) => string, set: (v: string) => void) => {
      const lab = el('label', '', name), s = el('select'); lab.title = title;
      s.append(...options.map(([v, t]) => new Option(t, v))); s.onchange = () => { set(s.value); s.blur(); };
      lab.append(s); box.append(lab);
      this.refreshers.push((x) => { if (document.activeElement !== s && s.value !== get(x)) s.value = get(x); });
    };
    pick('Weapons', 'Hold: never fire. Tight: only at known hostile contacts. Free: at anything not known to be friendly or neutral.', [['hold', 'hold'], ['tight', 'tight'], ['free', 'free']], (x) => x.standing.weapons, (v) => this.act.order({ type: 'standing', weapons: v as 'hold' | 'tight' | 'free' }));
    pick('Self-defence', 'Shoot down incoming weapons and evade without asking, even on weapons hold.', [['yes', 'allowed'], ['no', 'not allowed']], (x) => (x.standing.selfDefence ? 'yes' : 'no'), (v) => this.act.order({ type: 'standing', selfDefence: v === 'yes' }));
    if (u.homeId) pick('Fuel', 'Go back to base when there is only enough fuel left to get there, with a reserve.', [['yes', 'return in time'], ['no', 'stay out']], (x) => (x.standing.returnToBase ? 'yes' : 'no'), (v) => this.act.order({ type: 'standing', returnToBase: v === 'yes' }));
    const states = emissionStates(perf);
    if (states.length > 1) {
      pick('Emissions', 'Everything it transmits at once. The buttons below change one thing at a time.', [...states.map((k): [string, string] => [k, EMISSIONS[k].name]), ['', 'set by hand']], (x) => emissionState(x, perf) ?? '', (v) => { if (v) this.act.order({ type: 'emissions', state: v as EmissionState }); });
      box.querySelector<HTMLOptionElement>('option[value=""]')!.disabled = true;
    }
    return box;
  }

  /** Radar, active sonar and towed array: only what this unit carries. */
  private sensorSwitches(u: Unit): HTMLElement {
    const box = el('div', 'buttons sensors'), kinds = this.world.performance(u).sheet.sensors, on = (b: HTMLButtonElement, yes: boolean) => { b.classList.toggle('on', yes); b.setAttribute('aria-pressed', String(yes)); };
    const add = (key: string, title: string, click: () => void, show: (x: Unit) => [string, boolean]) => {
      const b = el('button'); b.title = `${title} (${key})`; b.onclick = click; box.append(b);
      this.refreshers.push((x) => { const [t, yes] = show(x); setText(b, t); on(b, yes); });
    };
    if (kinds.some((s) => s.kind === 'radar')) add('E', 'Searches, but can be heard far off', this.act.toggle.radar, (x) => [`Radar ${{ off: 'off', navigation: 'nav only', full: 'on' }[x.sensors.radar]}`, x.sensors.radar !== 'off']);
    if (kinds.some((s) => s.figures.pingLevel)) add('A', 'Gives range at once, but gives this ship away', this.act.toggle.activeSonar, (x) => [`Active sonar ${x.sensors?.pinging ? 'on' : 'off'}`, !!x.sensors?.pinging]);
    if (this.world.performance(u).sheet.domain === 'subsurface' && this.world.performance(u).get('chargeRate') > 0) add('S', 'Charges the battery at periscope depth, 8 kn or less. Very loud', this.act.toggle.snorkel, (x) => [`Snorkel ${x.snorkelling ? 'up' : 'down'}`, !!x.snorkelling]);
    if (kinds.some((s) => s.kind === 'ais')) add('I', 'Tells every ship in radio range who and where this ship is. It receives either way', this.act.toggle.ais, (x) => [`AIS ${x.sensors.ais ? 'on' : 'silent'}`, x.sensors.ais]);
    if (kinds.some((s) => s.mount === 'towed')) add('T', 'Streams at 15 kn or less', this.act.toggle.towedArray, (x) => {
      const a = x.sensors!.array;
      return [`Towed array ${a === 'stowed' ? 'in' : a}`, a === 'out' || a === 'streaming'];
    });
    return box;
  }

  private current(): Unit | undefined { return this.world.unit(this.shown?.split(' ')[0] ?? ''); }
}

/** The player's units, groups and missions. Shift+click picks several units to group or send together. */
export class UnitList {
  private built = '';
  readonly picked = new Set<string>();
  constructor(private root: HTMLElement, private world: World, private side: string, private act: PanelActions) {}
  update(units: Unit[], selected: string | null): void {
    const groups = this.world.missions.groups.filter((g) => g.side === this.side), missions = this.world.missions.all.filter((m) => m.side === this.side && (m.status === 'waiting' || m.status === 'running'));
    for (const id of this.picked) if (!units.some((u) => u.id === id && u.status !== 'lost' && u.domain !== 'land')) this.picked.delete(id);
    const key = JSON.stringify([units.map((u) => u.id + u.status), selected, [...this.picked], groups, missions.map((m) => [m.id, m.status, m.members.map((x) => x.state)])]);
    if (key === this.built) return;
    this.built = key;
    const chips = el('div', 'chips'), out: HTMLElement[] = [chips];
    for (const u of units) {
      const b = el('button', u.id === selected ? 'on' : '', u.name + (u.status === 'lost' ? ' (lost)' : u.status === 'landed' ? ` (${this.world.unit(u.aboard?.baseId ?? '')?.name})` : ''));
      b.classList.toggle('picked', this.picked.has(u.id));
      b.setAttribute('aria-pressed', String(u.id === selected)); b.title = 'Click to select, Shift+click to pick several';
      b.onclick = (e) => {
        if (!e.shiftKey) { this.picked.clear(); this.act.select(u.id); return; }
        if (!this.picked.size && selected && selected !== u.id) this.picked.add(selected);
        if (!this.picked.delete(u.id)) this.picked.add(u.id);
      };
      b.ondblclick = () => this.act.centre(u.id);
      chips.append(b);
    }
    const line = (text: string, title: string, click: () => void, ...extra: [string, () => void][]) => {
      const r = el('div', 'line'), b = el('button', 'plain', text); b.title = title; b.onclick = click; r.append(b);
      for (const [name, f] of extra) { const x = el('button', 'small', name); x.onclick = f; r.append(x); }
      out.push(r);
    };
    if (this.picked.size > 1) { const ids = [...this.picked]; line(`${ids.length} units picked`, '', () => {}, ['Group them', () => { this.picked.clear(); this.act.group(ids); }], ['Plan mission', () => { this.picked.clear(); this.act.plan(ids); }]); }
    const name = (id: string) => this.world.unit(id)?.name ?? id;
    for (const g of groups) line(`${g.name}: ${g.unitIds.map(name).join(', ')}`, 'Select the leader', () => this.act.select(g.unitIds[0]!), ['Plan mission', () => this.act.plan(g.unitIds)], ['Split up', () => this.act.issue({ type: 'disband', groupId: g.id })]);
    for (const m of missions) {
      const lead = this.world.missions.leader(m)?.unit.id ?? m.members.find((x) => x.state !== 'out')!.unitId;
      line(`${m.name}, ${m.status === 'waiting' ? 'not started' : m.members.some((x) => x.state === 'steered') ? 'being steered' : 'under way'}: ${m.members.filter((x) => x.state !== 'out').map((x) => name(x.unitId)).join(', ')}`, 'Select the leader and centre on it', () => { this.act.select(lead); this.act.centre(lead); });
    }
    this.root.replaceChildren(...out);
  }
}

const AFFILIATION = { hostile: 'Hostile', neutral: 'Neutral', unknown: 'Unknown' };

/** Everything the side has detected, as far as it knows it; the picked one opens up. */
export class ContactList {
  private rows = el('div', 'contacts');
  private heading = el('h2', '', 'Contacts');
  private shown = '';
  constructor(root: HTMLElement, private world: World, private act: PanelActions) { root.append(this.heading, this.rows); }

  update(contacts: Contact[], picked: number | null, from: Unit | undefined): void {
    const key = `${this.world.tick} ${picked} ${from?.id}`;
    if (key === this.shown) return;
    this.shown = key;
    setText(this.heading, `Contacts (${contacts.filter((c) => !c.lost).length} held${contacts.some((c) => c.lost) ? `, ${contacts.filter((c) => c.lost).length} lost` : ''})`);
    const rank = (c: Contact) => (c.lost ? 10 : 0) + { hostile: 0, unknown: 1, neutral: 2 }[c.affiliation];
    const sorted = [...contacts].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
    if (sorted.length) this.rows.querySelector('p')?.remove();
    // Rows are kept and refilled, so a click or a keyboard focus survives the refresh.
    while (this.rows.children.length > sorted.length) this.rows.lastChild!.remove();
    sorted.forEach((c, i) => {
      let row = this.rows.children[i] as HTMLElement | undefined;
      if (!row) { row = el('div'); row.append(el('button')); this.rows.append(row); }
      const b = row.firstChild as HTMLButtonElement, on = c.id === picked;
      if (!b.children.length) b.append(el('b'), el('span'), el('small'));
      b.className = on ? 'on' : ''; b.setAttribute('aria-expanded', String(on)); b.style.setProperty('--who', CONTACT_COLOUR[c.affiliation]); b.classList.toggle('lost', c.lost);
      b.onclick = () => this.act.pickContact(c.id); b.ondblclick = () => this.act.showContact(c.id);
      const e = c.estimate, line = c.lines[0];
      setText(b.children[0] as HTMLElement, c.label); setText(b.children[1] as HTMLElement, contactName(c, this.world));
      setText(b.children[2] as HTMLElement, c.lost ? `lost ${formatDuration(c.age)}` : e && from ? `${formatCourse(bearing(from.pos, e.pos))} ${formatNm(distance(from.pos, e.pos))}` : line ? `${formatCourse(line.bearing)}${line.mirror === undefined ? '' : ` or ${formatCourse(line.mirror)}`}` : '');
      let detail = row.children[1] as HTMLElement | undefined;
      if (!on) { detail?.remove(); return; }
      if (!detail) { detail = el('table', 'readings'); row.append(detail); }
      const facts: [string, string][] = [
        ['Identity', `${AFFILIATION[c.affiliation]}, ${['detected', 'detected', 'class known', 'type known'][c.level]}`],
        ...(c.name && c.typeId ? [['Type', this.world.sheet(c.typeId)?.name ?? c.typeId] as [string, string]] : []),
        ['Held by', c.methods.length ? c.methods.join(', ') : 'nothing now'],
        ['Last report', `${formatDuration(c.age)} ago`],
      ];
      if (e) {
        const crossed = e.a > 0.1 * NM ? 1 : 2, steady = e.speedError < Math.max(e.speed * 0.6, 3 * KNOT);
        facts.push(['Position', `within ${(e.a / NM).toFixed(crossed)} by ${(e.b / NM).toFixed(crossed)} nm${e.stale ? ', carried forward' : `, from ${e.method}`}`]);
        facts.push(['Movement', steady ? `${formatCourse(e.course)}, ${whole(e.speed / KNOT)} kn ± ${whole(e.speedError / KNOT)}` : 'not worked out yet']);
      } else facts.push(['Position', 'bearing only']);
      if (c.altitude !== null) facts.push(['Altitude', `${whole(Math.round(c.altitude / FOOT / 500) * 500)} ft`]);
      detail.replaceChildren(...facts.map(([k, v]) => { const tr = el('tr'); tr.append(el('th', '', k), el('td', '', v)); return tr; }));
    });
    if (!sorted.length && !this.rows.textContent) this.rows.append(el('p', 'quiet', 'Nothing detected yet.'));
  }
}

const RANK: Record<Level, number> = { critical: 0, alert: 1, notice: 2, log: 3 };

/**
 * Everything reported to the player. The log keeps it all, newest first. The alert list keeps only
 * what is waiting for the player, most pressing first; the pressing ones also show on the map.
 */
export class EventLog {
  private seen = 0;
  private open: SimEvent[] = [];
  private log = el('ol', 'log'); private alerts = el('ol', 'open');
  private tabs = [el('button', 'on', 'Alerts'), el('button', '', 'Event log')] as const;
  constructor(root: HTMLElement, private banners: HTMLElement, private world: World, private side: string, private act: PanelActions) {
    const bar = el('div', 'tabs'), clear = el('button', 'small', 'Dismiss all');
    this.tabs.forEach((b, i) => { b.onclick = () => { this.tabs.forEach((x, j) => { x.classList.toggle('on', i === j); x.setAttribute('aria-pressed', String(i === j)); }); this.alerts.hidden = clear.hidden = i !== 0; this.log.hidden = i !== 1; }; });
    clear.onclick = () => { this.open = []; this.show(); };
    this.log.hidden = true;
    bar.append(...this.tabs, clear); root.append(bar, this.alerts, this.log);
    this.show();
  }
  update(): void {
    const before = this.seen;
    for (; this.seen < this.world.events.length; this.seen++) {
      const e = this.world.events[this.seen]!;
      if (e.side !== this.side) continue;
      const li = el('li', e.level);
      li.append(el('time', '', formatTime(this.world.startMs + e.tick * 1000, false)), el('span', '', e.text));
      this.log.prepend(li);
      while (this.log.children.length > 200) this.log.lastChild!.remove();
      if (e.kind === 'unitLost') this.open = this.open.filter((x) => x.unitId !== e.unitId || x.trackId !== undefined); // nothing else about it matters now
      if (e.level !== 'log') this.open.push(e);
    }
    // An idle unit that has been given something to do no longer needs anyone.
    const idle = this.open.filter((e) => (e.kind === 'unitIdle' || e.kind === 'orderComplete') && this.busy(e.unitId));
    if (idle.length) this.open = this.open.filter((e) => !idle.includes(e));
    if (idle.length || before !== this.seen) this.show();
  }
  private busy(id: string): boolean { const u = this.world.unit(id); return !!this.world.missions.of(id) || u?.nav.kind === 'route' || u?.nav.kind === 'course' || u?.nav.kind === 'refuel'; }

  private show(): void {
    if (this.open.length > 60) this.open = this.open.slice(-60);
    const sorted = [...this.open].sort((a, b) => RANK[a.level] - RANK[b.level] || b.id - a.id), urgent = sorted.filter((e) => RANK[e.level] < 2);
    setText(this.tabs[0], `Alerts (${sorted.length})`);
    const buttons = (e: SimEvent) => {
      const go = el('button', 'small', e.trackId === undefined ? 'Show unit' : 'Show contact'), ok = el('button', 'small', 'Dismiss');
      const drop = () => { this.open = this.open.filter((x) => x !== e); this.show(); };
      go.onclick = () => { if (e.trackId === undefined) { this.act.select(e.unitId); this.act.centre(e.unitId); } else this.act.showContact(e.trackId); drop(); };
      ok.onclick = drop;
      return [go, ok];
    };
    this.alerts.replaceChildren(...sorted.map((e) => { const li = el('li', e.level), text = el('span', '', e.text), row = el('div', 'buttons'); row.append(...buttons(e)); text.append(row); li.append(el('time', '', formatTime(this.world.startMs + e.tick * 1000, false)), text); return li; }));
    if (!sorted.length) this.alerts.append(el('li', 'quiet', 'Nothing needs you.'));
    this.banners.replaceChildren(...urgent.slice(0, 3).map((e) => { const b = el('div', e.level); b.append(el('span', '', e.text), ...buttons(e)); return b; }), ...(urgent.length > 3 ? [el('div', 'more', `${urgent.length - 3} more in the alert list`)] : []));
  }
}
