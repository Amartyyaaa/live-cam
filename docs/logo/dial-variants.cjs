// Variations of the "camera dial" logo for Clock1t.
let uid = 0;
function dial({ ring = '#7C5CFF', gradient = null, lens = '#120D1A', tick = '#fff', accent = '#FFE14D', dot = '#FF5B2E', hand = null, bg = null, ticks = 12, glint = true } = {}) {
  const id = `g${++uid}`;
  const ringFill = gradient ? `url(#${id})` : ring;
  const defs = gradient
    ? `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">${gradient.map((c, i) => `<stop offset="${i / (gradient.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient></defs>`
    : '';
  const step = 12 / ticks;
  const marks = Array.from({ length: ticks }, (_, n) => {
    const i = n * step;
    const a = (i * Math.PI) / 6;
    const top = i === 0;
    const r1 = top ? 21 : 22.5, r2 = 26;
    const p = (r) => [32 + Math.sin(a) * r, 32 - Math.cos(a) * r].map((v) => v.toFixed(2));
    const [x1, y1] = p(r1), [x2, y2] = p(r2);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${top ? accent : tick}" stroke-width="${top ? 3.4 : ticks === 4 ? 2.8 : 2}" stroke-linecap="round"/>`;
  }).join('');
  const handSvg = hand ? `<line x1="32" y1="32" x2="${hand.x}" y2="${hand.y}" stroke="${hand.color}" stroke-width="3.2" stroke-linecap="round"/>` : '';
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">${defs}
    ${bg ? `<rect width="64" height="64" rx="15" fill="${bg}"/>` : ''}
    <g ${bg ? 'transform="translate(5.5 5.5) scale(.828)"' : ''}>
      <circle cx="32" cy="32" r="28" fill="${ringFill}"/>
      <circle cx="32" cy="32" r="19" fill="${lens}"/>
      ${marks}${handSvg}
      <circle cx="32" cy="32" r="${hand ? 6.5 : 8}" fill="${dot}"/>
      ${glint ? `<circle cx="${hand ? 34.3 : 35}" cy="${hand ? 29.6 : 28.5}" r="${hand ? 1.9 : 2.4}" fill="#fff" opacity=".9"/>` : ''}
    </g></svg>`;
}
module.exports = {
  original: dial(),
  sunset: dial({ gradient: ['#FF5B2E', '#FF2E7A', '#7C5CFF'], accent: '#FFE14D', dot: '#FFE14D' }),
  inverted: dial({ ring: '#FF5B2E', accent: '#FFE14D', dot: '#7C5CFF' }),
  hand: dial({ hand: { x: 44, y: 22, color: '#fff' } }),
  simple: dial({ ticks: 4 }),
  app: dial({ bg: '#1D1426', gradient: ['#8F73FF', '#6A4CF5'] }),
  mono: dial({ ring: '#F8F3FB', lens: '#120D1A', tick: '#120D1A', accent: '#120D1A', dot: '#F8F3FB', glint: false }),
};
