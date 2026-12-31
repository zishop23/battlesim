import { isAlert } from '../sim/events';
import type { Figure } from '../sim/datasheet';
import { bearing, distance } from '../sim/geo';
import type { Contact } from '../sim/picture';
import { FOOT, KNOT, NM, POUND } from '../sim/measure';
import { atmosphere } from '../sim/atmosphere';
import type { Order } from '../sim/orders';
import type { Unit } from '../sim/unit';
import { type World, formatCourse } from '../sim/world';
import { CONTACT_COLOUR, contactName } from './contacts';
import { formatDuration, formatNm, formatPosition, formatTime, whole } from './format';

export interface PanelActions {
  toggle: { radar(): void; activeSonar(): void; ais(): void; towedArray(): void };
  order(o: Order): void; plot(): void; centre(id: string): void; select(id: string): void; showContact(id: number): void; pickContact(id: number): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};
const setText = (e: HTMLElement, t: string) => { if (e.textContent !== t) e.textContent = t; };

function routeToGo(u: Unit): number {
  if (u.nav.kind !== 'route') return 0;
  let d = 0, from = u.pos;
  for (const p of u.nav.points.slice(u.nav.next)) { d += distance(from, p); from = p; }
  return d;
}

function describeOrder(u: Unit): string {
  if (u.status === 'lost') return 'Lost';
  switch (u.nav.kind) {
    case 'none': return u.orderedSpeed > 0 ? 'Keep heading' : u.speed > 0 ? 'No orders: stopping' : 'No orders: stopped';
    case 'course': return `Steer ${formatCourse(u.nav.course)}`;
    case 'hold': return 'Circling here';
    case 'route': {
      const d = routeToGo(u), n = u.nav.points.length;
      return `Waypoint ${u.nav.next + 1} of ${n}: ${formatNm(d)} to go, ${formatDuration(d / Math.max(u.speed, u.orderedSpeed * 0.5))}`;
    }
  }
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
    const perf = this.world.performance(u), air = u.domain === 'air', lost = u.status === 'lost';
    this.root.append(el('h2', '', u.name), el('p', 'quiet', perf.sheet.name));

    const table = el('table', 'readings');
    const row = (name: string, value: (u: Unit) => string) => {
      const tr = el('tr'), td = el('td');
      tr.append(el('th', '', name), td); table.append(tr);
      this.refreshers.push((x) => setText(td, value(x)));
    };
    row('Orders', describeOrder);
    row('Course', (x) => formatCourse(x.course));
    row('Speed', (x) => `${(x.speed / KNOT).toFixed(air ? 0 : 1)} kn${air ? `, Mach ${(x.speed / atmosphere(x.altitude).soundSpeed).toFixed(2)}` : ''}`);
    if (air) row('Altitude', (x) => `${whole(x.altitude / FOOT)} ft${Math.abs(x.verticalSpeed) > 0.5 ? `, ${x.verticalSpeed > 0 ? '+' : '−'}${whole(Math.abs(x.verticalSpeed) / FOOT * 60)} ft/min` : ''}`);
    else row('Depth here', (x) => { const e = this.world.terrain.elevation(x.pos); return e === null ? 'not mapped' : `${whole(-e)} m`; });
    row('Position', (x) => formatPosition(x.pos));
    if (!air) row('Sea', (x) => { const l = this.world.env.layer(x.pos); return `State ${this.world.env.seaState}, sound layer ${l === null ? 'none' : `${whole(l)} m`}`; });
    this.root.append(table);

    const fuel = el('div', 'fuel'), bar = el('div', 'bar'), fill = el('i'), text = el('p');
    bar.append(fill); fuel.append(bar, text); this.root.append(fuel);
    this.refreshers.push((x) => {
      const part = x.fuel / perf.get('fuelCapacity'), low = part <= perf.get('fuelLowFraction');
      fill.style.width = `${part * 100}%`;
      fuel.classList.toggle('low', low);
      const amount = air ? `${whole(x.fuel / POUND)} lb` : `${whole(x.fuel / 1000)} t`;
      const time = x.fuel / x.fuelFlow;
      const left = x.fuelFlow > 0 ? `. At this rate: ${formatDuration(time)}${x.speed > 1 ? `, ${whole((time * x.speed) / NM)} nm` : ''}` : '';
      setText(text, x.fuel <= 0 ? 'Out of fuel' : `Fuel ${Math.round(part * 100)}%, ${amount}${left}`);
    });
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
    this.root.append(orders);

    const buttons = el('div', 'buttons');
    const button = (name: string, key: string, f: () => void) => { const b = el('button', '', name); b.title = key; b.onclick = f; buttons.append(b); };
    button('Plot route', 'R', () => this.act.plot());
    button(air ? 'Circle here' : 'All stop', 'X', () => this.act.order({ type: 'stop' }));
    button('Centre', 'C', () => this.act.centre(u.id));
    this.root.append(buttons, this.sensorSwitches(u));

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
    for (const s of perf.sheet.sensors) { heading(s.name); figures(s.figures); }
    this.root.append(more);
  }

  /** Radar, active sonar and towed array: only what this unit carries. */
  private sensorSwitches(u: Unit): HTMLElement {
    const box = el('div', 'buttons sensors'), kinds = this.world.performance(u).sheet.sensors, on = (b: HTMLButtonElement, yes: boolean) => { b.classList.toggle('on', yes); b.setAttribute('aria-pressed', String(yes)); };
    const add = (key: string, title: string, click: () => void, show: (x: Unit) => [string, boolean]) => {
      const b = el('button'); b.title = `${title} (${key})`; b.onclick = click; box.append(b);
      this.refreshers.push((x) => { const [t, yes] = show(x); setText(b, t); on(b, yes); });
    };
    if (kinds.some((s) => s.kind === 'radar')) add('E', 'Searches, but can be heard far off', this.act.toggle.radar, (x) => [`Radar ${x.sensors?.radar ? 'on' : 'off'}`, !!x.sensors?.radar]);
    if (kinds.some((s) => s.figures.pingLevel)) add('A', 'Gives range at once, but gives this ship away', this.act.toggle.activeSonar, (x) => [`Active sonar ${x.sensors?.pinging ? 'on' : 'off'}`, !!x.sensors?.pinging]);
    if (kinds.some((s) => s.kind === 'ais')) add('I', 'Tells every ship in radio range who and where this ship is. It receives either way', this.act.toggle.ais, (x) => [`AIS ${x.sensors.ais ? 'on' : 'silent'}`, x.sensors.ais]);
    if (kinds.some((s) => s.mount === 'towed')) add('T', 'Streams at 15 kn or less', this.act.toggle.towedArray, (x) => {
      const a = x.sensors!.array;
      return [`Towed array ${a === 'stowed' ? 'in' : a}`, a === 'out' || a === 'streaming'];
    });
    return box;
  }

  private current(): Unit | undefined { return this.world.unit(this.shown?.split(' ')[0] ?? ''); }
}

export class UnitList {
  private built = '';
  constructor(private root: HTMLElement, private act: PanelActions) {}
  update(units: Unit[], selected: string | null): void {
    const key = units.map((u) => u.id + u.status).join() + selected;
    if (key === this.built) return;
    this.built = key;
    this.root.replaceChildren(...units.map((u) => {
      const b = el('button', u.id === selected ? 'on' : '', u.name + (u.status === 'lost' ? ' (lost)' : ''));
      b.setAttribute('aria-pressed', String(u.id === selected));
      b.onclick = () => this.act.select(u.id);
      b.ondblclick = () => this.act.centre(u.id);
      return b;
    }));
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

/** The newest events first, and a banner for each alert until it is dismissed. */
export class EventLog {
  private seen = 0;
  private list = el('ol');
  constructor(root: HTMLElement, private banners: HTMLElement, private world: World, private side: string, private act: PanelActions) {
    root.append(el('h2', '', 'Event log'), this.list);
  }
  update(): void {
    for (; this.seen < this.world.events.length; this.seen++) {
      const e = this.world.events[this.seen]!;
      if (e.side !== this.side) continue;
      const li = el('li', isAlert(e) ? 'alert' : '');
      li.append(el('time', '', formatTime(this.world.startMs + e.tick * 1000, false)), el('span', '', e.text));
      this.list.prepend(li);
      while (this.list.children.length > 200) this.list.lastChild!.remove();
      if (isAlert(e)) {
        const b = el('div'), show = el('button', '', e.trackId === undefined ? 'Show unit' : 'Show contact'), ok = el('button', '', 'Dismiss');
        show.onclick = () => { if (e.trackId === undefined) { this.act.select(e.unitId); this.act.centre(e.unitId); } else this.act.showContact(e.trackId); b.remove(); };
        ok.onclick = () => b.remove();
        b.append(el('span', '', e.text), show, ok);
        this.banners.append(b);
        while (this.banners.children.length > 3) this.banners.firstChild!.remove();
      }
    }
  }
}
