import { writeFileSync } from "node:fs";

const out = process.argv[2];
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif`;
const MONO = `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
const themes = {
  light: {
    text: "#1f2328",
    muted: "#59636e",
    accent: "#4f46e5",
    accentSoft: "#eef0ff",
    box: "#ffffff",
    border: "#d1d9e0",
    code: "#4f46e5",
  },
  dark: {
    text: "#f0f6fc",
    muted: "#9198a1",
    accent: "#818cf8",
    accentSoft: "#1e1b4b",
    box: "#151b23",
    border: "#3d444d",
    code: "#a5b4fc",
  },
};
const icon = (t, x, y, s) => `
  <g transform="translate(${x} ${y}) scale(${s / 80})">
    <rect width="80" height="80" rx="18" fill="${t.accent}"/>
    <rect x="16" y="14" width="34" height="44" rx="5" fill="#ffffff" opacity="0.45"/>
    <rect x="26" y="22" width="38" height="46" rx="5" fill="#ffffff"/>
    <rect x="33" y="31" width="20" height="4" rx="2" fill="${t.accent}" opacity="0.55"/>
    <rect x="33" y="39" width="14" height="4" rx="2" fill="${t.accent}" opacity="0.55"/>
    <path d="M36 54 l6 6 l12 -13" fill="none" stroke="${t.accent}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`;
for (const [name, t] of Object.entries(themes)) {
  writeFileSync(
    `${out}/logo-${name}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="96" viewBox="0 0 560 96" role="img" aria-label="Job Application Factory">
  ${icon(t, 0, 8, 80)}
  <text x="100" y="50" font-family="${FONT}" font-size="34" font-weight="700" fill="${t.text}" letter-spacing="-0.5">Job Application Factory</text>
  <text x="101" y="78" font-family="${MONO}" font-size="17" fill="${t.muted}">$ jaf</text>
</svg>
`,
  );
  const steps = [
    ["Scout", "jaf scout", "Find employers", "in your field"],
    ["Discover", "jaf discover", "Read public", "ATS job feeds"],
    ["Screen", "jaf screen", "Gate eligibility,", "agent fit review"],
    ["Rank", "jaf rank", "Score against", "your preferences"],
    ["Apply", "jaf workers", "Your agent fills", "the form in Chrome"],
    ["Record", "jaf stats", "Every submission", "kept on file"],
  ];
  const W = 132,
    G = 21,
    H = 128,
    Y = 20;
  let g = "";
  steps.forEach(([title, cmd, l1, l2], i) => {
    const x = i * (W + G) + 1;
    const hl = title === "Apply";
    g += `
  <rect x="${x}" y="${Y}" width="${W}" height="${H}" rx="12" fill="${hl ? t.accentSoft : t.box}" stroke="${hl ? t.accent : t.border}" stroke-width="${hl ? 2 : 1.25}"/>
  <text x="${x + 14}" y="${Y + 30}" font-family="${FONT}" font-size="12" font-weight="600" fill="${t.muted}">0${i + 1}</text>
  <text x="${x + 14}" y="${Y + 54}" font-family="${FONT}" font-size="19" font-weight="700" fill="${t.text}">${title}</text>
  <text x="${x + 14}" y="${Y + 76}" font-family="${MONO}" font-size="11.5" fill="${t.code}">${cmd}</text>
  <text x="${x + 14}" y="${Y + 100}" font-family="${FONT}" font-size="12" fill="${t.muted}">${l1}</text>
  <text x="${x + 14}" y="${Y + 116}" font-family="${FONT}" font-size="12" fill="${t.muted}">${l2}</text>`;
    if (i < steps.length - 1) {
      const ax = x + W + 3,
        ay = Y + H / 2;
      g += `
  <path d="M${ax} ${ay} h${G - 8} m-5 -5 l5 5 l-5 5" fill="none" stroke="${t.muted}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
  });
  const ax = 4 * (W + G) + 1;
  g += `
  <text x="${ax + W / 2}" y="${Y + H + 26}" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="600" fill="${t.accent}">you authorize submits</text>
  <text x="${1 + (4 * (W + G) - G) / 2}" y="${Y + H + 26}" text-anchor="middle" font-family="${FONT}" font-size="12" fill="${t.muted}">local SQLite workspace  ·  public ATS feeds  ·  your own signed-in agent CLI</text>`;
  writeFileSync(
    `${out}/pipeline-${name}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="920" height="184" viewBox="0 0 920 184" role="img" aria-label="Pipeline: scout, discover, screen, rank, apply, record">${g}
</svg>
`,
  );
}
