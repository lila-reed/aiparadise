/** 棋馆自绘线性工具图标。只传入本地常量，每个按钮另有文字或 aria-label。 */
const STROKES = {
  eye: '<path d="M2 12Q12-3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  sound: '<path d="M11 4 5.5 9H2v6h3.5l5.5 5zM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  muted: '<path d="M11 4 5.5 9H2v6h3.5l5.5 5zM16 9l6 6m0-6-6 6"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="18" cy="19" r="3"/><circle cx="5" cy="12" r="3"/><path d="m8 10 7-4M8 14l7 4"/>',
  rules: '<path d="M2.5 5q4-2 9.5 1 5.5-3 9.5-1v14q-4-2-9.5 1-5.5-3-9.5-1ZM12 6v14"/>',
  record: '<path d="M6 17V5a2.5 2.5 0 0 0-5 0v2h5M3.5 2.5h13A2.5 2.5 0 0 1 19 5v12M6 17h16v1a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3ZM10 8h5m-5 4h3"/>',
  undo: '<path d="M9 5 3 11l6 6M3 11h11q7 0 7 8"/>',
  hint: '<path d="M9 17c0-3-4-3.5-4-8a7 7 0 0 1 14 0c0 4.5-4 5-4 8ZM10 21h4m-4-11 2 2 2-2m-2 2v5"/>',
  flag: '<path d="M5 22V3m0 1c6-5 9 4 16-1l-2 6 2 5c-7 5-10-4-16 1"/>',
  refresh: '<path d="M20.5 10a8.5 8.5 0 1 0-2.3 8M21 4v6h-6"/>',
  rotate: '<path d="M3 8a10 10 0 0 1 16-3l2 3m0-5v5h-5m5 8a10 10 0 0 1-16 3l-2-3m0 5v-5h5"/><circle cx="12" cy="12" r="2.6"/>',
  frame: '<path d="M3 9V4a1 1 0 0 1 1-1h5m6 0h5a1 1 0 0 1 1 1v5m0 6v5a1 1 0 0 1-1 1h-5m-6 0H4a1 1 0 0 1-1-1v-5"/>',
  shrink: '<path d="M3 9h6V3m6 0v6h6m0 6h-6v6m-6 0v-6H3"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  play: '<path fill="currentColor" d="M6 4v16l13-8z"/>',
  pause: '<path stroke-width="4" d="M8 5v14m8-14v14"/>',
  prev: '<path d="M6 5v14m13-14L9 12l10 7z"/>',
  next: '<path d="M18 5v14M5 5l10 7-10 7z"/>',
  upload: '<path d="M12 16V3M7 8l5-5 5 5M4 15v5h16v-5"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  settings: '<path d="M3 7h3m6 0h9M3 17h10m6 0h2"/><circle cx="9" cy="7" r="3"/><circle cx="16" cy="17" r="3"/>',
  exit: '<path d="M12 4H4v16h8m-2-8h11m-4-4 4 4-4 4"/>',
  robot: '<rect x="3" y="7" width="18" height="14" rx="4"/><path d="M12 7V4m-4 9v2m8-2v2M1 12v4m22-4v4"/><circle cx="12" cy="3" r="1.4"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 21v-2.5q0-4 7-4t7 4V21M16 4a4 4 0 0 1 0 8m2 3q4 0 4 4v2"/>',
  globe: '<circle cx="12" cy="12" r="9.6"/><ellipse cx="12" cy="12" rx="4" ry="9.6"/><path d="M2.5 12h19"/>',
  check: '<path d="m5 12 4 4L20 5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
  compass: '<path d="M8 2v20M16 2v20M2 8h20M2 16h20"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
};

/** 返回固定图标的 SVG，不插入输入文本。 */
export function icon(name, size = 19) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${STROKES[name]}</svg>`;
}

/** 顶部玩家席位使用的原创半身头像，小熊猫与白色机关猫。 */
export function portrait(bot) {
  const panda = `
    <path fill="#477d73" d="M0 0h100v100H0z"/><circle cx="38" cy="35" r="43" fill="#b6d9c0"/>
    <path fill="#20554c" d="M8 101q5-32 42-31t42 31"/>
    <path fill="#f6dec1" d="m25 81 27 18 24-19-6-6-39 1z"/>
    <path fill="#252f2e" d="M29 38Q5-2 33 9l16 16M66 38q28-43 1-29L49 23"/>
    <path fill="#ffefd6" d="M25 38Q10 8 32 16l9 9m31 12q14-29-9-21l-9 10"/>
    <path fill="#2b3535" d="M30 37Q20 14 34 21l6 8m28 7q11-22-3-16l-7 10"/>
    <path fill="#c54e26" d="M16 42C19 9 76 9 82 40l8 20-7-2q2 9 5 10l-9-1C71 94 22 92 14 63l-5 1 5-10-7 1z"/>
    <path fill="#ec8239" d="M18 44Q27 16 49 20q24-2 33 27L61 62H37z"/>
    <path fill="#fff1d0" d="M11 46q15-17 26-12c-17 4-13 11-16 15l13-4 11 12h12l12-13 7 5q-1-9-12-16 17 1 22 17l5 9-7-2 3 9-6-1Q67 85 50 80 26 81 14 63l-5 1 6-11-7 1z"/>
    <path fill="#6f3823" d="M22 68q7-25 18-23l2 10-10 18zm56-1Q71 42 62 44l-3 10 10 19z"/>
    <ellipse fill="#fff3d6" cx="51" cy="65" rx="16" ry="12"/>
    <g fill="#272d2c"><ellipse cx="36" cy="53" rx="4.5" ry="6"/><ellipse cx="66" cy="53" rx="4.5" ry="6"/>
    <path d="M45 59q6-4 12 0-5 10-12 0"/></g>
    <path d="M46 66q3 4 5 0 3 4 6 0" fill="none" stroke="#503d33" stroke-width="1.6" stroke-linecap="round"/>
    <g fill="#fff"><circle cx="37" cy="51" r="1.6"/><circle cx="67" cy="51" r="1.6"/></g>
    <path d="M20 85q21 3 36 15H39l-24-8zm59 0q-19 4-33 15h18l21-8z" fill="#1f4240"/>`;
  const cat = `
    <path fill="#daa869" d="M0 0h100v100H0z"/><circle cx="67" cy="47" r="48" fill="#f8da93"/>
    <path fill="#456863" d="M14 100q5-29 36-28 31-1 36 28"/>
    <path fill="#f7f2d8" d="M18 104q2-21 32-19t32 19"/>
    <path fill="#234744" d="M8 49Q8-5 22 8l21 20m49 22Q92-6 78 8L59 28"/>
    <path fill="#83b9ac" d="M12 45q-1-39 9-28l13 12m54 16q1-39-9-28L66 29"/>
    <rect x="2" y="41" width="96" height="24" rx="10" fill="#223e3e"/>
    <rect x="5" y="45" width="90" height="15" rx="5" fill="#e6a348"/>
    <path d="M10 57q0-36 40-36t40 36q0 27-40 27T10 57" fill="#b7c9bb"/>
    <path d="M11 53q0-33 39-33t39 33q0 25-39 25T11 53" fill="#fff9e9"/>
    <path d="M18 56q0-17 16-17h32q16 0 16 17 0 15-32 15T18 56" fill="#1e3e3d"/>
    <path d="M20 54q0-13 14-13h27L40 62Q22 63 20 54" fill="#38645e"/>
    <g fill="#8ff9d4"><rect x="31" y="47" width="7" height="13" rx="3.5"/><rect x="62" y="47" width="7" height="13" rx="3.5"/></g>
    <path d="M45 58q5 6 10 0" fill="none" stroke="#b2f2db" stroke-width="2.5" stroke-linecap="round"/>
    <path fill="#224642" d="M47 17h6v12h-6zM33 84l17 5 17-5-5 14-12-5-12 5z"/>
    <circle cx="50" cy="13" r="7" fill="#c5572f"/><circle cx="48" cy="11" r="2" fill="#ffe5a3"/>
    <circle cx="50" cy="91" r="5" fill="#d29846"/>`;
  return `<svg aria-hidden="true" viewBox="0 0 100 100">${bot ? cat : panda}</svg>`;
}
