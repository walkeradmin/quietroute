const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); n.append(...kids); return n; };
const NAMES = ['This page', 'Entry', 'Mix 1', 'Mix 2', 'Mix 3', 'Exit', 'BNB node'];

// Two routes, drawn like a metro map: the direct one is closed, the mixnet one is open.
function draw(kind, box, points, path, direct, stop, label) {
  const packet = s('circle', { class: 'packet', r: 6 }); packet.style.offsetPath = `path('${path}')`;
  const lit = s('path', { class: 'route lit', d: path, pathLength: 100 });
  const stations = points.map(([x, y]) => s('circle', { class: 'station', cx: x, cy: y, r: 9 }));
  const svg = s('svg', { class: kind, viewBox: box, role: 'img', 'aria-label': 'The direct route from this page to the BNB node is closed. The open route goes through the Nym mixnet: entry, three mixes, exit.' },
    s('path', { class: 'direct', d: direct }), s('g', { class: 'stop', transform: `translate(${stop})` }, s('circle', { r: 12 }), s('path', { d: 'M-4.5-4.5l9 9m0-9l-9 9' })), s('text', { class: 'closed', x: label[0], y: label[1], 'text-anchor': label[2] }, 'Direct: blocked'),
    s('path', { class: 'route', d: path }), lit, ...stations, packet,
    ...points.map(([x, y, tx, ty, a], i) => s('text', { x: tx, y: ty, 'text-anchor': a, class: i % 6 ? '' : 'end' }, NAMES[i])));
  return { svg, lit, stations, packet };
}

export function createMap(root) {
  const maps = [
    draw('wide', '0 0 1080 176', [[30, 40, 14, 18, 'start'], [250, 130, 250, 164, 'middle'], [400, 130, 400, 164, 'middle'], [540, 130, 540, 164, 'middle'], [680, 130, 680, 164, 'middle'], [830, 130, 830, 164, 'middle'], [1050, 40, 1066, 18, 'end']], 'M30 40h90l90 90h660l90-90h90', 'M46 40h988', '540 40', [540, 18, 'middle']),
    draw('tall', '0 0 330 368', [[24, 24, 48, 29, 'start'], [196, 104, 220, 109, 'start'], [196, 146, 220, 151, 'start'], [196, 188, 220, 193, 'start'], [196, 230, 220, 235, 'start'], [196, 272, 220, 277, 'start'], [24, 352, 48, 357, 'start']], 'M24 24v26l54 54h118v168h-118l-54 54v26', 'M24 64v248', '24 188', [46, 193, 'start']),
  ];
  root.prepend(...maps.map(m => m.svg));
  let moving = [];
  return {
    progress(p) { for (const m of maps) { m.lit.style.strokeDashoffset = 100 - p * 100; m.stations.forEach((c, i) => c.classList.toggle('on', p >= i / 6 - .001)); } },
    busy(on) {
      root.classList.toggle('busy', on);
      if (on && !moving.length && !matchMedia('(prefers-reduced-motion: reduce)').matches) moving = maps.map(m => m.packet.animate([{ offsetDistance: '0%' }, { offsetDistance: '100%' }], { duration: 900, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' }));
      if (!on) { for (const a of moving) a.cancel(); moving = []; }
    },
  };
}
