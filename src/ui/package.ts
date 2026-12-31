import { el } from './dom';
import { offset, parseTime, showTime } from './times';
import { formatPosition } from './format';
import { signatures, layout, profiles, roles } from '../sim/strikes';
import { weapons } from '../sim/combat';
import { FOOT, NM } from '../sim/measure';
import { bearing, destination, type LatLon } from '../sim/geo';
import type { World } from '../sim/world';
import type { MissionSpec, Role, TimeSpec, Waypoint } from '../sim/missions/types';

/** Work on independent drafts. Only the final button submits orders. */
export function packageEditor(w: World, side: string, base: MissionSpec, done: () => void) {
  const modal = el('dialog', 'package'),
    head = el('header'),
    columns = el('div', 'packageColumns'),
    editor = el('section'),
    timeline = el('section'),
    foot = el('footer');
  const launch = el('button', 'go', 'Start package'),
    message = el('span'),
    title = el('h2', '', 'Strike package');
  let hour = w.missions.hHour[side] ?? Math.ceil((w.time + 3600) / 60) * 60;
  const units = w.units.filter((u) => u.side === side && u.status !== 'lost' && u.domain !== 'land');
  const choose = (id: string): Role => {
    const u = w.unit(id)!;
    return w.performance(u).tanker
      ? 'tanker'
      : u.arms?.kit.startsWith('echo')
        ? 'decoy carrier'
        : u.typeId === 'ea-18g'
          ? 'jammer'
          : 'striker';
  };
  const build = (id: string, role: Role) => {
    const u = w.unit(id)!,
      end = base.target?.pos;
    const route = base.route.length
      ? base.route
      : end
        ? [{ lat: end.lat, lon: end.lon }]
        : [destination(u.pos, u.course, u.domain === 'air' ? 75000 : 5000)];
    const s = layout(u, role, route);
    if (base.weapons) s.weapons = base.weapons;
    if (base.start) s.start = base.start;
    if (base.returnDamage) s.returnDamage = base.returnDamage;
    return s;
  };
  const specs = base.unitIds.filter((id) => !w.missions.of(id)).map((id) => build(id, choose(id)));
  const active = () =>
    w.missions.all.filter(
      (m) => m.side === side && m.packageId !== undefined && ['running', 'waiting'].includes(m.status),
    );
  const button = (name: string, fn: () => void) => {
    const b = el('button', '', name);
    b.onclick = fn;
    return b;
  };
  function pick<T extends string>(label: string, options: [T, string][], v: string, fn: (v: T) => void) {
    const s = el('select');
    s.ariaLabel = label;
    for (const [key, text] of options) s.add(new Option(text, key));
    s.value = v;
    s.onchange = () => {
      fn(s.value as T);
      render();
    };
    return s;
  }
  function field(label: string, value: string, fn: (v: string) => boolean, placeholder = '') {
    const x = el('input');
    x.ariaLabel = label;
    x.title = label;
    x.value = value;
    x.placeholder = placeholder;
    x.oninput = () => {
      x.setCustomValidity(fn(x.value.trim()) ? '' : 'Check ' + label);
      refresh();
    };
    return x;
  }
  function number(label: string, v: number, fn: (v: number) => void) {
    return field(label, String(v), (s) => {
      if (!s || !Number.isFinite(+s)) return false;
      fn(+s);
      return true;
    });
  }
  function clock(
    label: string,
    t: TimeSpec | undefined,
    fn: (v: TimeSpec | undefined) => void,
    hint = 'optional',
  ) {
    return field(
      label,
      showTime(t, w.startMs),
      (v) => {
        const parsed = parseTime(v, w.startMs, w.time);
        if (parsed === null) return false;
        fn(parsed);
        return true;
      },
      hint,
    );
  }
  const h = field('Package H-hour', showTime({ clock: hour }, w.startMs), (v) => {
    const t = parseTime(v, w.startMs, w.time);
    if (!t || !('clock' in t)) return false;
    hour = t.clock;
    return true;
  });
  const close = () => modal.close();
  head.append(title, 'Shared H-hour · UTC', h, button('Close', close));
  columns.append(editor, timeline);
  foot.append(message, launch);
  modal.append(head, columns, foot);
  document.body.append(modal);
  modal.onclose = () => modal.remove();
  const row = (parent: HTMLElement, ...items: (Node | string)[]) => {
    const line = el('div', 'packageRow');
    line.append(...items);
    parent.append(line);
  };
  function coords(p: LatLon, parent: HTMLElement) {
    row(
      parent,
      'Lat',
      number('Latitude', +p.lat.toFixed(5), (v) => (p.lat = v)),
      'Lon',
      number('Longitude', +p.lon.toFixed(5), (v) => (p.lon = v)),
    );
  }
  const targets = () => w.combat.tracks(side).filter((c) => !c.lost && c.estimate && c.affiliation !== 'neutral');
  function render() {
    const scroll = editor.scrollTop;
    editor.replaceChildren(
      el(
        'p',
        'quiet',
        'Draw a common route in Plan first, or edit coordinates below. Times accept UTC or H−5. Change a role to reset its route.',
      ),
    );
    const running = active();
    if (running.length) {
      const activeBox = el('article');
      editor.append(activeBox);
      row(
        activeBox,
        el('strong', '', 'Under way'),
        button('Apply shared H-hour', () => {
          if (!h.checkValidity() || hour < w.time) {
            message.textContent = 'Enter a future H-hour';
            return;
          }
          const result = w.issue({ side, plan: { type: 'hHour', at: hour } });
          message.textContent = result.ok ? 'Shared H-hour moved' : result.reason;
        }),
      );
      for (const id of new Set(running.map((m) => m.packageId))) {
        const group = running.filter((m) => m.packageId === id);
        row(
          activeBox,
          'Package ' + id,
          button('Abort package', () => {
            for (const m of group) w.issue({ side, plan: { type: 'cancel', missionId: m.id } });
            render();
          }),
        );
        for (const m of group) {
          const pending = m.spec.route.filter((p, i) => p.release && !m.released?.includes(i)).length;
          row(
            activeBox,
            m.name + ' · ' + m.status + ' · ' + pending + ' pending',
            button('Abort unit', () => {
              w.issue({ side, plan: { type: 'cancel', missionId: m.id } });
              render();
            }),
          );
        }
      }
    }
    for (const [index, s] of specs.entries()) {
      const u = w.unit(s.unitIds[0]!)!,
        role = s.task!.role,
        card = el('article');
      editor.append(card);
      row(
        card,
        el('strong', '', u.name),
        pick<Role>(
          'Role',
          roles.map((r) => [r, r]),
          role,
          (r) => (specs[index] = build(u.id, r)),
        ),
        button('Remove', () => {
          specs.splice(index, 1);
          render();
        }),
      );
      row(
        card,
        'Start',
        clock('Start', s.start, (t) => (s.start = t), 'now'),
        'Weapons',
        pick(
          'Orders',
          (['hold', 'tight', 'free'] as const).map((x) => [x, x]),
          s.weapons ?? u.standing.weapons,
          (x) => (s.weapons = x),
        ),
      );
      if (role === 'escort' && u.domain === 'air') {
        const modes = ['route', 'close', 'sweep', 'high', 'patrol'] as const;
        row(
          card,
          'Mode',
          pick(
            'Escort mode',
            modes.map((k) => [
              k,
              {
                route: 'Independent route',
                close: 'Close escort',
                sweep: 'Forward sweep',
                high: 'High cover',
                patrol: 'Area patrol',
              }[k],
            ]),
            s.escort?.mode ?? 'route',
            (mode) => {
              delete s.station;
              delete s.onStation;
              delete s.finish;
              delete s.escort;
              if (mode === 'route') return;
              s.escort = { mode, distance: { close: 2, sweep: 10, high: 4, patrol: 12 }[mode] * NM, angle: 135 };
              s.finish = { h: 1800 };
              s.escortId ??= specs.find(
                (x) => x !== s && x.task?.role === 'striker' && w.unit(x.unitIds[0]!)?.domain === 'air',
              )?.unitIds[0];
              if (mode === 'patrol') {
                s.station = { ...(s.route.at(-1) ?? u.pos) };
                s.onStation = { h: 0 };
              }
            },
          ),
        );
        const e = s.escort;
        if (e) {
          if (e.mode === 'patrol' && s.station) {
            coords(s.station, card);
            row(
              card,
              'Patrol from',
              clock('Patrol from', s.onStation, (t) => (s.onStation = t)),
            );
          } else {
            const options = units.filter((x) => x.domain === 'air' && x !== u);
            row(
              card,
              'Protect',
              pick<string>(
                'Protect',
                [['', 'Select aircraft'], ...options.map((x) => [x.id, x.name] as [string, string])],
                s.escortId ?? '',
                (id) => (s.escortId = id),
              ),
            );
          }
          row(
            card,
            e.mode === 'patrol' ? 'Radius nm' : 'Distance nm',
            number('Escort distance', e.distance / NM, (x) => (e.distance = x * NM)),
            'Until',
            clock('Escort end', s.finish, (t) => (s.finish = t)),
          );
          if (e.mode === 'close')
            row(
              card,
              'Bearing off nose °',
              number('Bearing', e.angle, (x) => (e.angle = x)),
            );
          if (e.mode === 'high')
            row(
              card,
              'Above · ft',
              number('Above', Math.round((e.above ?? 1500) / FOOT), (x) => (e.above = x * FOOT)),
            );
          if (e.mode === 'sweep')
            row(
              card,
              'Lead seconds · 0 uses distance',
              number('Lead seconds', e.seconds ?? 0, (x) => (e.seconds = x)),
            );
          continue;
        }
      }
      const jam = s.task!.jam;
      if (jam) {
        row(
          card,
          'Jam · minutes from H',
          number('Jam from', jam.from / 60, (x) => (jam.from = x * 60)),
          'to',
          number('Jam until', jam.until / 60, (x) => (jam.until = x * 60)),
        );
        row(
          card,
          pick<string>(
            'Aim jammer',
            [['', 'Sector'], ...targets().map((c) => [String(c.id), c.label] as [string, string])],
            String(jam.track ?? ''),
            (v) => (jam.track = v ? +v : undefined),
          ),
          ...(jam.track === undefined
            ? ['Bearing °', number('Heading', jam.heading, (x) => (jam.heading = x))]
            : []),
          'Width °',
          number('Width', jam.width, (x) => (jam.width = x)),
        );
      }
      if (role === 'striker' || role === 'decoy carrier')
        card.append(
          el(
            'small',
            'quiet',
            'Use a blank release time for waypoint passage. A clock or H time fires at the position then reached.',
          ),
        );
      if (s.station) {
        row(
          card,
          'Tanker station',
          clock('On station', s.onStation, (t) => (s.onStation = t)),
          'Until',
          clock('End', s.finish, (t) => (s.finish = t)),
        );
        coords(s.station, card);
      }
      const stores = [
        ...new Set(
          u.arms!.bays.flatMap((b) =>
            Object.keys(b.load).filter(
              (k) => b.load[k]! > 0 && ['drone', 'missile', 'torpedo'].includes(weapons.get(k)!.kind),
            ),
          ),
        ),
      ];
      if (!stores.length && ['striker', 'decoy carrier'].includes(role))
        card.append(el('p', 'bad', 'No stores. Rearm this unit in Weapons & damage first.'));
      for (const [i, p] of s.route.entries()) {
        const box = el('div', 'packagePoint');
        card.append(box);
        row(
          box,
          el('b', '', 'WP ' + (i + 1)),
          'Arrive',
          clock('Arrival', p.time, (t) => (p.time = t), 'cruise'),
          button('Delete', () => {
            s.route.splice(i, 1);
            render();
          }),
        );
        coords(p, box);
        if (u.domain === 'air') {
          const tankers = units.filter((x) => x !== u && w.performance(x).tanker);
          row(
            box,
            'ft',
            number(
              'Altitude ft',
              Math.round((p.altitude ?? s.altitude ?? 0) / FOOT),
              (x) => (p.altitude = x * FOOT),
            ),
            pick<string>(
              'Tanker meeting',
              [['', 'No refuel'], ...tankers.map((x) => [x.id, x.name] as [string, string])],
              p.refuel?.tankerId ?? '',
              (id) => (p.refuel = id ? { tankerId: id } : undefined),
            ),
          );
        }
        if (!stores.length) continue;
        row(
          box,
          'Release',
          pick<string>(
            'Store',
            [['', 'None'], ...stores.map((k) => [k, weapons.get(k)!.shortName] as [string, string])],
            p.release?.weapon ?? '',
            (id) => {
              if (!id) {
                delete p.release;
                return;
              }
              p.release = {
                weapon: id,
                count: 1,
                ...(id.startsWith('echo')
                  ? {
                      profile: 'cruise' as const,
                      ...(id === 'echo-j'
                        ? { jam: { from: -180, until: 300, heading: Math.round(u.course), width: 90 } }
                        : {}),
                      route: s.route.slice(i + 1).map(({ lat, lon }) => ({ lat, lon })),
                    }
                  : { track: base.target?.trackId }),
              };
            },
          ),
        );
        const r = p.release;
        if (!r) continue;
        row(
          box,
          'Qty',
          number('Quantity', r.count, (x) => (r.count = x)),
          'When',
          clock('Release time', r.at, (t) => (r.at = t), 'on passage'),
        );
        if (r.weapon.startsWith('echo')) {
          row(
            box,
            'Profile',
            pick(
              'Profile',
              profiles.map((k) => [k, k]),
              r.profile!,
              (v) => (r.profile = v),
            ),
          );
          row(
            box,
            'Radar return',
            pick<string>(
              'Radar return',
              signatures.map((k) => [k, k]),
              r.signature ?? 'standard',
              (x) => (r.signature = x),
            ),
          );
          const jam = r.jam;
          if (jam) {
            row(
              box,
              'Jam · minutes from H',
              number('Jam from', jam.from / 60, (x) => (jam.from = x * 60)),
              'to',
              number('Jam until', jam.until / 60, (x) => (jam.until = x * 60)),
            );
            row(
              box,
              pick<string>(
                'Aim jammer',
                [['', 'Sector'], ...targets().map((c) => [String(c.id), c.label] as [string, string])],
                String(jam.track ?? ''),
                (v) => (jam.track = v ? +v : undefined),
              ),
              ...(jam.track === undefined
                ? ['Bearing °', number('Heading', jam.heading, (x) => (jam.heading = x))]
                : []),
              'Width °',
              number('Width', jam.width, (x) => (jam.width = x)),
            );
          }
          const route = (r.route ??= []);
          for (const [k, pt] of route.entries()) {
            coords(pt, box);
            row(
              box,
              'Height m',
              field(
                'Echo altitude',
                String(pt.altitude ?? ''),
                (v) => {
                  pt.altitude = v ? +v : undefined;
                  return !v || Number.isFinite(+v);
                },
                'profile',
              ),
              'Speed m/s',
              field(
                'Echo speed',
                String(pt.speed ?? ''),
                (v) => {
                  pt.speed = v ? +v : undefined;
                  return !v || Number.isFinite(+v);
                },
                'profile',
              ),
              'Loiter s',
              number('Loiter seconds', pt.loiter ?? 0, (x) => (pt.loiter = x)),
            );
            row(
              box,
              button('Delete decoy point ' + (k + 1), () => {
                route.splice(k, 1);
                render();
              }),
            );
          }
          row(
            box,
            button('+ Decoy point', () => {
              route.push(destination(route.at(-1) ?? p, u.course, 10000));
              render();
            }),
          );
        } else {
          const options = targets().filter((c) => weapons.get(r.weapon)!.targets.includes(c.domain));
          row(
            box,
            'Target',
            pick<string>(
              'Target track',
              [['', 'Choose track'], ...options.map((c) => [String(c.id), c.label] as [string, string])],
              String(r.track ?? ''),
              (v) => (r.track = v ? +v : undefined),
            ),
          );
        }
      }
      row(
        card,
        button('+ Waypoint', () => {
          const last = s.route.at(-1) ?? u.pos;
          const p: Waypoint = destination(
            last,
            s.route.length ? bearing(u.pos, last) : u.course,
            u.domain === 'air' ? 50000 : 5000,
          );
          s.route.push(p);
          render();
        }),
      );
    }
    const more = units.filter((u) => !w.missions.of(u.id) && !specs.some((s) => s.unitIds[0] === u.id));
    row(
      editor,
      pick<string>(
        'Add unit',
        [['', '+ Add unit'], ...more.map((u) => [u.id, u.name] as [string, string])],
        '',
        (id) => {
          if (id) specs.push(build(id, choose(id)));
        },
      ),
    );
    editor.scrollTop = scroll;
    refresh();
  }
  function refresh() {
    if (modal.querySelector(':invalid')) {
      launch.disabled = true;
      message.textContent = 'Check highlighted fields';
      return;
    }
    const result = w.strikes.check(side, hour, specs);
    timeline.replaceChildren(el('h2', '', 'Joint timeline'));
    // Shared horizontal time scale, including H even if every event is earlier.
    if (result.events.length) {
      const chart = el('div', 'packageChart');
      const lo = Math.min(hour, result.events[0]!.time),
        hi = Math.max(hour, result.events.at(-1)!.time);
      const percent = (t: number) => 3 + (94 * (t - lo)) / Math.max(1, hi - lo) + '%';
      const lane = (name: string) => {
        const line = el('div', 'packageLane'),
          rail = el('div', 'rail');
        line.append(el('span', '', name), rail);
        chart.append(line);
        return rail;
      };
      const marker = (rail: HTMLElement, t: number, cls: string, text = '') => {
        const node = el('span', cls, text);
        node.style.left = percent(t);
        rail.append(node);
        return node;
      };
      marker(lane('Time · UTC'), hour, 'hourMark', 'H');
      for (const name of new Set(result.events.map((e) => e.unit))) {
        const events = result.events.filter((e) => e.unit === name);
        const rail = lane(name);
        marker(rail, hour, 'hourMark');
        const first = events[0]!,
          last = events.at(-1)!;
        const path = marker(rail, first.time, 'flightLine');
        path.style.right = 'calc(100% - ' + percent(last.time) + ')';
        const jam = events.find((e) => e.what === 'Jam on'),
          off = events.find((e) => e.what === 'Jam off');
        if (jam && off) {
          const band = marker(rail, jam.time, 'jamBand');
          band.style.right = 'calc(100% - ' + percent(off.time) + ')';
        }
        for (const event of events) {
          const key = event.what.startsWith('Release')
            ? 'release'
            : event.what.startsWith('First ETA')
              ? 'arrival'
              : '';
          const dot = marker(rail, event.time, 'tickMark ' + key);
          dot.title = showTime({ clock: Math.round(event.time) }, w.startMs) + ' · ' + event.what;
        }
      }
      chart.append(el('small', 'quiet', '● Waypoint   ◆ Release   ○ First ETA   ▰ Jamming'));
      timeline.append(chart);
    }
    for (const m of active()) {
      const box = el('div', 'activePackage');
      box.append(el('strong', '', m.name + ' · ' + m.status));
      for (const [i, p] of m.spec.route.entries()) {
        const r = p.release;
        if (!r) continue;
        const when = showTime(r.at ?? p.time, w.startMs) || 'WP ' + (i + 1);
        box.append(
          el(
            'p',
            '',
            when + ' · ' + r.count + ' × ' + r.weapon + (m.released?.includes(i) ? ' · processed' : ' · pending'),
          ),
        );
      }
      const jam = m.spec.task?.jam;
      if (jam)
        box.append(
          el(
            'p',
            '',
            'Jam H' +
              offset(jam.from) +
              ' to H' +
              offset(jam.until) +
              (w.strikes.state.jamming.some((x) => x.mission === m.id) ? ' · ON' : ''),
          ),
        );
      timeline.append(box);
    }
    if (!specs.length && active().length) {
      launch.disabled = true;
      message.textContent = 'Select additional units to plan another package.';
      return;
    }
    const bad = !h.checkValidity();
    launch.disabled = bad || result.problems.some((p) => p.level === 'error');
    message.textContent = bad
      ? 'Check highlighted fields'
      : launch.disabled
        ? 'Resolve errors before launch'
        : result.problems.some((p) => p.level === 'bad')
          ? 'Review warnings before launch'
          : 'Checks passed';
    for (const p of result.problems) timeline.append(el('p', p.level, p.text));
    for (const e of result.events) {
      const item = el('div', 'timelineEvent'),
        tag = el('strong', '', e.what);
      if (/Release|Jam|ETA/.test(e.what)) item.classList.add('action');
      const delta = Math.round(e.time - hour);
      const stamp = el('b', '', delta ? 'H' + offset(delta) : 'H');
      stamp.append(el('small', '', showTime({ clock: Math.round(e.time) }, w.startMs)));
      const body = el('div');
      body.append(
        el('small', '', e.unit),
        tag,
        el(
          'small',
          '',
          formatPosition(e.pos) + (e.fuel === undefined ? '' : ' · ' + Math.round(e.fuel * 100) + '% fuel'),
        ),
      );
      item.append(stamp, body);
      timeline.append(item);
    }
  }
  launch.onclick = () => {
    refresh();
    if (launch.disabled) return;
    const r = w.issue({ side, plan: { type: 'package', specs, hour } });
    if (r.ok) {
      close();
      done();
    } else message.textContent = r.reason;
  };
  render();
  modal.showModal();
  const timer = window.setInterval(() => {
    if (!modal.open) window.clearInterval(timer);
    else refresh();
  }, 3000);
}
