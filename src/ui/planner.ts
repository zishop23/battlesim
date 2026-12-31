import {packageEditor} from './package';
import type { LatLon } from '../sim/geo';
import { FOOT, KNOT, NM, POUND } from '../sim/measure';
import { type Plan, defaultSpacing, pointName } from '../sim/missions/plan';
import type { MissionKind, MissionSpec, TimeSpec, Waypoint } from '../sim/missions/types';
import type { Contact } from '../sim/picture';
import { cannotRefuel } from '../sim/refuel';
import { EMISSIONS, type EmissionState, type StandingOrders, type Unit, emissionStates } from '../sim/unit';
import type { World } from '../sim/world';
import { contactName } from './contacts';
import { el, setText } from './dom';
import { formatDuration, formatPosition, formatTime, whole } from './format';
import { parseTime, showTime } from './times';

export type Drawing = 'route' | 'area' | 'target' | 'escort' | 'station';
const KINDS: Record<MissionKind, string> = { transit: 'Transit', patrol: 'Patrol', search: 'Search', escort: 'Escort', strike: 'Strike', tanker: 'Tanker' };
const PROMPT: Record<Drawing, string> = {
  route: 'Click the map to add waypoints.', area: 'Click the corners of the area.', target: 'Click the target: a contact, or any point.', escort: 'Click the unit to escort.', station: 'Click where the tanker should circle and wait.',
};

interface Draft {
  kind: MissionKind; unitIds: string[]; route: Waypoint[]; area: LatLon[];
  target?: MissionSpec['target']; escortId?: string; station?: LatLon;
  start?: TimeSpec; finish?: TimeSpec; onStation?: TimeSpec; targetTime?: TimeSpec;
  speed?: number; altitude?: number; laneSpacing?: number; thenReturn: boolean; returnFuel?: number; returnDamage?: number;
  emissions?: EmissionState; weapons?: StandingOrders['weapons'];
}

/** The mission planning panel. It only builds a plan and shows what the simulation says about it; nothing moves until Start. */
export class Planner {
  draft: Draft | null = null;
  drawing: Drawing | null = null;
  plan: Plan | null = null;
  private stale = true;
  private checkedAt = 0;
  /** Boxes whose text could not be read, by name. */
  private unread = new Set<string>();
  private form = el('div', 'form');
  private result = el('div', 'result');
  private startButton = el('button', 'go', 'Start mission');
  private contacts: Contact[] = [];

  constructor(private root: HTMLElement, private prompt: HTMLElement, private world: World, private side: string, private done: (unitIds: string[]) => void) {}

  open(unitIds: string[]): void {
    const ready = (id: string) => { const u = this.unit(id); return !!u && u.domain !== 'land' && u.status !== 'lost'; };
    const units = unitIds.filter(ready), air = this.unit(units[0])?.domain === 'air';
    this.draft = { kind: 'transit', unitIds: units, route: [], area: [], thenReturn: false, returnFuel: air ? 0.4 : 0.3, returnDamage: 0.3 };
    this.unread.clear(); this.draw('route'); this.build();
  }
  close(): void { this.draft = null; this.plan = null; this.draw(null); this.root.hidden = true; }

  /** The draft as the simulation takes it, leaving out boxes that do not belong to this kind of mission. */
  spec(): MissionSpec | null {
    const d = this.draft;
    if (!d) return null;
    const area = d.kind === 'patrol' || d.kind === 'search', air = this.unit(d.unitIds[0])?.domain === 'air';
    const s: MissionSpec = { kind: d.kind, unitIds: d.unitIds, route: d.kind === 'escort' ? [] : d.route.map((p) => { const { altitude, refuel, ...rest } = p; return { ...rest, ...(air && altitude !== undefined ? { altitude } : {}), ...(air && refuel && d.kind !== 'tanker' ? { refuel } : {}) }; }) };
    if (area) s.area = d.area;
    if (d.kind === 'tanker' && d.station) s.station = d.station;
    if ((area || d.kind === 'tanker') && d.onStation) s.onStation = d.onStation;
    if (d.kind === 'search' && d.laneSpacing) s.laneSpacing = d.laneSpacing;
    if (d.kind === 'escort' && d.escortId) s.escortId = d.escortId;
    if (d.kind === 'strike' && d.target) s.target = { ...d.target, ...(d.targetTime ? { time: d.targetTime } : {}) };
    if (d.start) s.start = d.start;
    if (d.finish && d.kind !== 'transit' && d.kind !== 'strike') s.finish = d.finish;
    if (d.speed && d.kind !== 'escort') s.speed = d.speed;
    if (air && d.altitude) s.altitude = d.altitude;
    if (d.thenReturn) s.thenReturn = true;
    for (const k of ['returnFuel', 'returnDamage'] as const) if (d[k] && !(d.kind === 'tanker' && k === 'returnFuel')) s[k] = d[k]!;
    if (d.emissions) s.emissions = d.emissions;
    if (d.weapons) s.weapons = d.weapons;
    return s;
  }

  // ---------- drawing on the map ----------

  draw(what: Drawing | null): void {
    this.drawing = what;
    this.prompt.hidden = !what;
    if (what) setText(this.prompt.querySelector('span')!, PROMPT[what]);
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-draw]')) { const on = b.dataset.draw === what; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
  }
  /** A click on the map while drawing. */
  click(at: LatLon, unitId: string | null, contact: Contact | undefined): void {
    const d = this.draft;
    if (!d) return;
    if (this.drawing === 'route') { d.route.push(at); this.build(); }
    if (this.drawing === 'area') { d.area.push(at); this.build(); }
    if (this.drawing === 'target') { d.target = contact?.estimate ? { pos: contact.estimate.pos, trackId: contact.id } : { pos: at }; this.draw(null); this.build(); }
    if (this.drawing === 'escort' && unitId) { d.escortId = unitId; this.draw(null); this.build(); }
    if (this.drawing === 'station') { d.station = at; this.draw(null); this.build(); }
  }
  undo(): void {
    const d = this.draft;
    if (!d) return;
    if (this.drawing === 'route') d.route.pop(); else if (this.drawing === 'area') d.area.pop(); else return;
    this.build();
  }

  // ---------- the form ----------

  private unit(id: string | undefined): Unit | undefined { return this.world.units.find((u) => u.id === id && u.side === this.side); }
  private hHour(): number | null { return this.world.missions.hHour[this.side] ?? null; }

  private build(): void {
    const d = this.draft!, w = this.world, first = this.unit(d.unitIds[0]), air = first?.domain === 'air', scroll = this.form.scrollTop;
    this.root.hidden = false; this.form.replaceChildren(); this.stale = true;
    const changed = () => { this.stale = true; }, rebuild = () => this.build();
    const row = (name: string, ...parts: (HTMLElement | string)[]) => { const r = el('div', 'field'); r.append(el('span', 'name', name), ...parts); this.form.append(r); return r; };
    const box = (name: string, value: string, hint: string, take: (text: string) => boolean) => {
      const i = el('input'); i.value = value; i.placeholder = hint; i.setAttribute('aria-label', name);
      i.oninput = () => { const ok = take(i.value); i.classList.toggle('wrong', !ok); i.setAttribute('aria-invalid', String(!ok)); if (ok) this.unread.delete(name); else this.unread.add(name); changed(); };
      i.onkeydown = (e) => { if (e.key === 'Enter') i.blur(); };
      return i;
    };
    const time = (name: string, value: TimeSpec | undefined, set: (t: TimeSpec | undefined) => void) => box(name, showTime(value, w.startMs), '14:30 or H−20', (text) => { const t = parseTime(text, w.startMs, w.time); if (t !== null) set(t); return t !== null; });
    const number = (name: string, value: number | undefined, unit: number, hint: string, set: (n: number | undefined) => void, most = Infinity) => box(name, value === undefined ? '' : String(Math.round(value / unit)), hint, (text) => {
      const n = Number(text.replace(/[,\s%]/g, '')), ok = Number.isFinite(n) && n >= 0 && n <= most; if (ok) set(text.trim() ? n * unit : undefined); return ok;
    });
    const drawButton = (what: Drawing, name: string) => { const b = el('button', this.drawing === what ? 'on' : '', name); b.dataset.draw = what; b.setAttribute('aria-pressed', String(this.drawing === what)); b.onclick = () => this.draw(this.drawing === what ? null : what); return b; };
    const small = (name: string, title: string, f: () => void) => { const b = el('button', 'small', name); b.title = title; b.setAttribute('aria-label', title); b.onclick = f; return b; };

    const top = el('div', 'top'), shut = el('button', '', 'Close');
    shut.onclick = () => this.close(); top.append(el('h2', '', 'Plan a mission'), shut);

    const kinds = el('div', 'choice');
    const tankers = d.unitIds.length > 0 && d.unitIds.every((id) => { const u = this.unit(id); return !!u && !!w.performance(u).tanker; });
    for (const k of Object.keys(KINDS) as MissionKind[]) {
      if (k === 'tanker' && !tankers && d.kind !== 'tanker') continue;
      const b = el('button', k === d.kind ? 'on' : '', KINDS[k]); b.setAttribute('aria-pressed', String(k === d.kind));
      b.onclick = () => { d.kind = k; this.draw(k === 'escort' ? 'escort' : k === 'strike' ? 'target' : k === 'tanker' ? 'station' : k === 'transit' ? 'route' : 'area'); rebuild(); };
      kinds.append(b);
    }
    this.form.append(kinds);

    const units = el('div', 'chips');
    for (const u of w.units.filter((x) => x.side === this.side && x.domain !== 'land' && x.status !== 'lost')) {
      const at = d.unitIds.indexOf(u.id), b = el('button', at >= 0 ? 'on' : '', at === 0 && d.unitIds.length > 1 ? `${u.name} (leads)` : u.name); b.setAttribute('aria-pressed', String(at >= 0));
      b.onclick = () => { if (at >= 0) d.unitIds.splice(at, 1); else d.unitIds.push(u.id); rebuild(); };
      units.append(b);
    }
    for (const g of w.missions.groups.filter((x) => x.side === this.side)) { const b = el('button', 'group', g.name); b.title = 'Pick the whole group'; b.onclick = () => { d.unitIds = g.unitIds.filter((id) => this.unit(id)?.status !== 'lost'); rebuild(); }; units.append(b); }
    row('Units', units);
    const joint=el('button','go','Strike package & timeline'); joint.onclick=()=>{this.draw(null);packageEditor(w,this.side,this.spec()!,()=>{this.close();this.done(d.unitIds)})}; this.form.append(joint);

    if (d.kind === 'escort') row('Escort', el('b', '', this.unit(d.escortId)?.name ?? 'nobody yet'), drawButton('escort', 'Pick on map'));
    if (d.kind === 'tanker') row('Wait at', el('b', '', d.station ? formatPosition(d.station) : 'not picked'), drawButton('station', 'Pick on map'));
    if (d.kind === 'patrol' || d.kind === 'search') row('Area', el('b', '', d.area.length ? `${d.area.length} corners` : 'not drawn'), drawButton('area', 'Draw'), ...(d.area.length ? [small('Clear', 'Clear the area', () => { d.area = []; this.draw('area'); rebuild(); })] : []));
    if (d.kind === 'strike') {
      const c = d.target?.trackId === undefined ? undefined : this.contacts.find((x) => x.id === d.target!.trackId);
      row('Target', el('b', '', !d.target ? 'not picked' : c ? `${c.label} ${contactName(c, w)}` : 'a point on the map'), drawButton('target', 'Pick on map'));
      row('Time over target', time('Time over target', d.targetTime, (t) => { if (t) d.targetTime = t; else delete d.targetTime; }));
    }
    if (d.kind !== 'escort') {
      row(d.kind === 'transit' ? 'Route' : 'Way in', el('b', '', d.route.length ? `${d.route.length} waypoint${d.route.length > 1 ? 's' : ''}` : d.kind === 'transit' ? 'not drawn' : 'direct'), drawButton('route', 'Draw'), ...(d.route.length ? [small('Clear', 'Clear the route', () => { d.route = []; rebuild(); })] : []));
      if (d.route.length) {
        const t = el('table', 'points'), head = el('tr'); head.append(el('th'), el('th', '', 'Be there at'), ...(air ? [el('th', '', 'Altitude, ft')] : []), el('th')); t.append(head);
        d.route.forEach((p, i) => {
          const tr = el('tr'), cell = (e: HTMLElement) => { const td = el('td'); td.append(e); tr.append(td); };
          cell(el('b', '', String(i + 1)));
          cell(time(`Waypoint ${i + 1} time`, p.time, (v) => { if (v) p.time = v; else delete p.time; }));
          if (air) cell(number(`Waypoint ${i + 1} altitude, feet`, p.altitude, FOOT, 'same', (n) => { if (n) p.altitude = n; else delete p.altitude; }, 70000));
          cell(small('×', `Remove waypoint ${i + 1}`, () => { d.route.splice(i, 1); this.unread.clear(); rebuild(); }));
          t.append(tr);
          // Only tankers this aircraft can take fuel from.
          const from = first && d.kind !== 'tanker' ? w.units.filter((x) => x.side === this.side && x.status !== 'lost' && !d.unitIds.includes(x.id) && cannotRefuel(first, x, (y) => w.performance(y)) === null) : [];
          if (!from.length) return;
          const s = el('select'), line = el('tr'), td = el('td'); td.colSpan = 3;
          s.setAttribute('aria-label', `Waypoint ${i + 1}: refuel from`);
          s.append(new Option('no refuelling here', ''), ...from.map((x) => new Option(`refuel from ${x.name}`, x.id))); s.value = p.refuel?.tankerId ?? '';
          s.onchange = () => {
            if (!s.value) delete p.refuel; else {
              p.refuel = { tankerId: s.value };
              // The meeting is wherever, and unless a time is set whenever, the tanker is already due.
              const m = w.missions.of(s.value)?.mission.spec;
              if (m?.station) { p.lat = m.station.lat; p.lon = m.station.lon; if (m.onStation && !p.time) p.time = m.onStation; }
            }
            rebuild();
          };
          td.append(s);
          if (p.refuel) td.append(' to ', number(`Waypoint ${i + 1}: fill to, percent`, p.refuel.upTo, 0.01, '100', (n) => { if (n) p.refuel!.upTo = n; else delete p.refuel!.upTo; }, 100), ' %');
          line.append(el('td'), td); t.append(line);
        });
        this.form.append(t);
      }
    }
    if (d.kind === 'patrol' || d.kind === 'search' || d.kind === 'tanker') row('On station at', time('On station at', d.onStation, (t) => { if (t) d.onStation = t; else delete d.onStation; }));
    row('Start', time('Start', d.start, (t) => { if (t) d.start = t; else delete d.start; }), el('small', '', 'blank: at once'));
    if (d.kind !== 'transit' && d.kind !== 'strike') row('Finish', time('Finish', d.finish, (t) => { if (t) d.finish = t; else delete d.finish; }), el('small', '', d.kind === 'search' ? 'blank: when covered' : d.kind === 'tanker' ? 'blank: until low on fuel' : 'blank: until told'));
    row('H-hour', box('H-hour', this.hHour() === null ? '' : showTime({ clock: this.hHour()! }, w.startMs), 'not set', (text) => {
      const t = parseTime(text, w.startMs, w.time);
      return t !== null && (t === undefined || 'clock' in t) && w.issue({ side: this.side, plan: { type: 'hHour', at: t === undefined ? null : t.clock } }).ok;
    }), el('small', '', 'shared by every mission'));

    if (d.kind !== 'escort') row('Speed', number('Speed, knots', d.speed, KNOT, 'cruise', (n) => { if (n) d.speed = n; else delete d.speed; }), el('small', '', 'kn, where no time is set'));
    if (air) row('Altitude', number('Altitude, feet', d.altitude, FOOT, 'as now', (n) => { if (n) d.altitude = n; else delete d.altitude; }, 70000), el('small', '', 'ft'));
    if (d.kind === 'search') row('Lanes', number('Lane spacing, nautical miles', d.laneSpacing, NM, String(Math.round(defaultSpacing(air) / NM)), (n) => { if (n) d.laneSpacing = n; else delete d.laneSpacing; }), el('small', '', 'nm apart'));
    if (d.kind !== 'tanker') row('Turn back at', number('Turn back at fuel, percent', d.returnFuel, 0.01, 'never', (n) => { if (n) d.returnFuel = n; else delete d.returnFuel; }, 100), el('small', '', '% fuel'));
    row('Retreat at', number('Retreat at damage, percent', d.returnDamage, 0.01, 'never', (n) => { if (n) d.returnDamage = n; else delete d.returnDamage; }, 100), el('small', '', '% damage (from step 4)'));
    const back = el('input'), lab = el('label', 'tick'); back.type = 'checkbox'; back.checked = d.thenReturn; back.onchange = () => { d.thenReturn = back.checked; changed(); }; lab.append(back, 'Come back here when done'); this.form.append(lab);
    const pick = <T extends string>(name: string, value: T | undefined, options: [T, string][], set: (v: T | undefined) => void) => {
      const s = el('select'); s.setAttribute('aria-label', name); s.append(new Option('leave as they are', ''), ...options.map(([v, t]) => new Option(t, v))); s.value = value ?? '';
      s.onchange = () => { set((s.value || undefined) as T | undefined); changed(); }; row(name, s);
    };
    if (first) pick('Emissions', d.emissions, emissionStates(w.performance(first)).map((k): [EmissionState, string] => [k, EMISSIONS[k].name]), (v) => { if (v) d.emissions = v; else delete d.emissions; });
    pick('Weapons', d.weapons, [['hold', 'hold'], ['tight', 'tight'], ['free', 'free']], (v) => { if (v) d.weapons = v; else delete d.weapons; });

    this.startButton.onclick = () => {
      const spec = this.spec();
      if (!spec || this.unread.size) return;
      const r = w.issue({ side: this.side, plan: { type: 'mission', spec } });
      if (r.ok) { this.close(); this.done(spec.unitIds); } else this.result.prepend(el('p', 'error', r.reason));
    };
    this.root.replaceChildren(top, this.form, this.result, this.startButton);
    this.form.scrollTop = scroll;
  }

  /** Checks the plan again after a change, and now and then while time runs. */
  update(contacts: Contact[]): void {
    this.contacts = contacts;
    if (!this.draft || (!this.stale && Math.abs(this.world.time - this.checkedAt) < 60)) return;
    this.stale = false; this.checkedAt = this.world.time;
    const plan = this.plan = this.world.planMission(this.side, this.spec()!), at = (t: number) => formatTime(this.world.startMs + Math.round(t / 60) * 60e3, false), out: HTMLElement[] = [el('h2', '', 'Plan check')];
    if (this.unread.size) out.push(el('p', 'error', `Cannot read: ${[...this.unread].join(', ')}.`));
    for (const p of plan.problems) out.push(el('p', p.level, p.text));
    if (!plan.problems.some((p) => p.level !== 'info') && !this.unread.size) out.push(el('p', 'good', 'Every time, height and fuel level can be met.'));
    if (plan.legs.length) {
      const t = el('table'), head = el('tr'); head.append(...['To', 'Speed', 'Arrive', 'Fuel left'].map((x) => el('th', '', x))); t.append(head);
      for (const l of plan.legs) {
        const tr = el('tr', plan.problems.some((p) => p.level === 'bad' && p.leg === plan.legs.indexOf(l)) ? 'bad' : ''), p = plan.path[l.to]!;
        const name = p.role === 'way' ? `Waypoint ${l.to + 1}` : p.role === 'track' && l.to === plan.path.findIndex((x) => x.role === 'track') ? 'Area' : p.role === 'track' ? `Area, leg ${l.to - plan.path.findIndex((x) => x.role === 'track') + 1}` : pointName(p, l.to).replace(/^(the|its) /, '').replace(/^./, (c) => c.toUpperCase());
        tr.append(el('td', '', name), el('td', '', `${Math.round(l.speed / KNOT)} kn`), el('td', '', at(l.arrive)), el('td', '', `${Math.round(l.fuel * 100)}%`)); t.append(tr);
        if (l.refuel) { const r = el('tr', 'refuel'); r.append(el('td', '', 'Refuel'), el('td', '', `${whole(Math.round(l.refuel.kg / POUND / 100) * 100)} lb`), el('td', '', formatDuration(l.refuel.seconds)), el('td', '', `${Math.round(l.refuel.fuel * 100)}%`)); t.append(r); }
      }
      out.push(t);
    }
    if (plan.end !== null) out.push(el('p', 'info', `Starts ${at(plan.start)}, over about ${at(plan.end)} (${formatDuration(plan.end - plan.start)}).`));
    this.result.replaceChildren(...out);
    this.startButton.disabled = this.unread.size > 0 || plan.problems.some((p) => p.level === 'error');
    setText(this.startButton, plan.problems.some((p) => p.level === 'bad') ? 'Start anyway' : 'Start mission');
  }
}
