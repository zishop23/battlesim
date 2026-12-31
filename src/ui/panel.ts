import { isAlert } from '../sim/events';
import { distance } from '../sim/geo';
import { FOOT, KNOT, NM, POUND } from '../sim/measure';
import { atmosphere } from '../sim/atmosphere';
import type { Order } from '../sim/orders';
import type { Unit } from '../sim/unit';
import { type World, formatCourse } from '../sim/world';
import { formatDuration, formatNm, formatPosition, formatTime, whole } from './format';

export interface PanelActions {
  order(o: Order): void; plot(): void; centre(id: string): void; select(id: string): void;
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
    this.root.append(buttons);

    const more = el('details'), sheet = el('table', 'sheet');
    more.append(el('summary', '', 'Data sheet'), el('p', 'quiet', 'Public estimates. This run’s true figures lie somewhere in each range.'), sheet);
    for (const [k, f] of Object.entries(perf.sheet.figures)) {
      const tr = el('tr'), name = k.replace(/([A-Z])/g, ' $1').toLowerCase();
      const n = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 4 });
      tr.title = f.source;
      tr.append(el('th', '', name[0]!.toUpperCase() + name.slice(1)), el('td', '', `${n(f.value)} ${f.unit}`), el('td', 'quiet', f.min === f.max ? '' : `${n(f.min)}–${n(f.max)}`));
      sheet.append(tr);
    }
    this.root.append(more);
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
        const b = el('div'), show = el('button', '', 'Show unit'), ok = el('button', '', 'Dismiss');
        show.onclick = () => { this.act.select(e.unitId); this.act.centre(e.unitId); b.remove(); };
        ok.onclick = () => b.remove();
        b.append(el('span', '', e.text), show, ok);
        this.banners.append(b);
        while (this.banners.children.length > 3) this.banners.firstChild!.remove();
      }
    }
  }
}
