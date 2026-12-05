// Four original logo concepts for Clock1t (64×64 icons).
module.exports = {
  tick: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
    <path d="M14 44 L9 58 L26 51 Z" fill="#FF5B2E" stroke="#FF5B2E" stroke-width="4" stroke-linejoin="round"/>
    <circle cx="33" cy="29" r="24" fill="#FF5B2E"/>
    <circle cx="33" cy="10.5" r="2.4" fill="#fff" opacity=".85"/>
    <path d="M21 29.5 L29.5 38 L45 20.5" fill="none" stroke="#fff" stroke-width="6.2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="29.5" cy="38" r="4.2" fill="#fff"/>
  </svg>`,
  meet: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
    <circle cx="32" cy="32" r="27" fill="#1D1426" stroke="#FFE14D" stroke-width="5"/>
    <path d="M32 40 L21.5 22" stroke="#FF5B2E" stroke-width="5" stroke-linecap="round"/>
    <path d="M32 40 L42.5 22" stroke="#7C5CFF" stroke-width="5" stroke-linecap="round"/>
    <circle cx="20.5" cy="20" r="6.5" fill="#FF5B2E"/>
    <circle cx="43.5" cy="20" r="6.5" fill="#7C5CFF"/>
    <circle cx="32" cy="40" r="4" fill="#fff"/>
  </svg>`,
  mono: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF5B2E"/><stop offset=".55" stop-color="#FF2E7A"/><stop offset="1" stop-color="#7C5CFF"/></linearGradient></defs>
    <rect width="64" height="64" rx="17" fill="url(#g)"/>
    <text x="32" y="45" text-anchor="middle" font-family="Bricolage Grotesque" font-weight="800" font-size="38" letter-spacing="-2" fill="#fff">1t</text>
    <circle cx="51" cy="13" r="4" fill="#FFE14D"/>
  </svg>`,
  lens: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
    <circle cx="32" cy="32" r="28" fill="#7C5CFF"/>
    <circle cx="32" cy="32" r="19" fill="#120D1A"/>
    ${Array.from({ length: 12 }, (_, i) => {
      const a = (i * Math.PI) / 6;
      const r1 = i === 0 ? 21 : 22.5, r2 = 26;
      const x1 = 32 + Math.sin(a) * r1, y1 = 32 - Math.cos(a) * r1, x2 = 32 + Math.sin(a) * r2, y2 = 32 - Math.cos(a) * r2;
      return `<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" stroke="${i === 0 ? '#FFE14D' : '#fff'}" stroke-width="${i === 0 ? 3.4 : 2}" stroke-linecap="round"/>`;
    }).join('')}
    <circle cx="32" cy="32" r="8" fill="#FF5B2E"/>
    <circle cx="35" cy="28.5" r="2.4" fill="#fff" opacity=".9"/>
  </svg>`,
};
