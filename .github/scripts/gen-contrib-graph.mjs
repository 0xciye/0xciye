#!/usr/bin/env node
// Generates dual-theme (light + dark) Kyoto Print contribution line chart SVGs.
// Palette & contrast ratios match DESIGN.md (all text >= 4.5:1 WCAG AA).
// Usage: GITHUB_TOKEN=... node .github/scripts/gen-contrib-graph.mjs [username] [outDir]

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const username = process.argv[2] || process.env.GITHUB_ACTOR || "0xciye";
const outDir = process.argv[3] || "assets";
const daysCount = Number(process.env.GRAPH_DAYS || 31);
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!token) {
  console.error("Missing GITHUB_TOKEN or GH_TOKEN environment variable.");
  process.exit(1);
}

const THEMES = {
  light: {
    file: "contrib-light.svg",
    bg: "#fdfdfb",
    border: "#e4e0d8",
    baseline: "#c8c2b6",
    grid: "#ece8df",
    ink: "#161514",
    muted: "#52524e",
    accent: "#a82634",
    areaOpacity: "0.06",
    zeroDotFill: "#fdfdfb",
    zeroDotStroke: "#b8b2a6",
  },
  dark: {
    file: "contrib-dark.svg",
    bg: "#0d1117",
    border: "#262c36",
    baseline: "#38414e",
    grid: "#1a2029",
    ink: "#e6edf3",
    muted: "#9aa4b2",
    accent: "#f27480",
    areaOpacity: "0.08",
    zeroDotFill: "#0d1117",
    zeroDotStroke: "#48515e",
  },
};

const query = `
  query ($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
            }
          }
        }
      }
    }
  }
`;

async function fetchCalendar() {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "0xciye-contrib-graph",
    },
    body: JSON.stringify({ query, variables: { login: username } }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${await res.text()}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL error: ${JSON.stringify(json.errors)}`);
  }

  const cal = json.data?.user?.contributionsCollection?.contributionCalendar;
  if (!cal || !Array.isArray(cal.weeks)) {
    throw new Error(`User "${username}" contribution calendar not found.`);
  }

  const allDays = cal.weeks.flatMap((w) => w.contributionDays);
  return {
    totalYear: cal.totalContributions,
    days: allDays.slice(-daysCount),
  };
}

// Fritsch-Carlson monotone cubic Hermite spline (prevents overshoot below 0 or above peaks).
function buildMonotonePath(pts) {
  const n = pts.length;
  if (n === 0) return "";
  if (n === 1) return `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;

  const dx = new Array(n - 1);
  const dy = new Array(n - 1);
  const m = new Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1].x - pts[i].x;
    dy[i] = pts[i + 1].y - pts[i].y;
    m[i] = dx[i] === 0 ? 0 : dy[i] / dx[i];
  }

  const t = new Array(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];

  for (let i = 1; i < n - 1; i++) {
    t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  }

  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
    } else {
      const a = t[i] / m[i];
      const b = t[i + 1] / m[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const s = 3 / h;
        t[i] = s * a * m[i];
        t[i + 1] = s * b * m[i];
      }
    }
  }

  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3;
    const cp1x = pts[i].x + seg;
    const cp1y = pts[i].y + t[i] * seg;
    const cp2x = pts[i + 1].x - seg;
    const cp2y = pts[i + 1].y - t[i + 1] * seg;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${pts[i + 1].x.toFixed(2)} ${pts[i + 1].y.toFixed(2)}`;
  }
  return d;
}

function niceYAxis(maxVal) {
  if (maxVal <= 10) return { yMax: 10, step: 5 };
  const rawStep = maxVal / 3;
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  let step;
  if (norm <= 1) step = 1 * mag;
  else if (norm <= 2) step = 2 * mag;
  else if (norm <= 5) step = 5 * mag;
  else step = 10 * mag;
  const yMax = Math.max(step, Math.ceil(maxVal / step) * step);
  return { yMax, step };
}

function formatShortDate(iso) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = Number(iso.slice(5, 7)) - 1;
  const d = Number(iso.slice(8, 10));
  return `${months[m] ?? ""} ${d}`;
}

function escapeXml(str) {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function renderSvg({ totalYear, days }, theme) {
  const width = 900;
  const height = 244;
  const pad = { left: 52, right: 32, top: 68, bottom: 44 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const sumWindow = days.reduce((acc, d) => acc + d.contributionCount, 0);
  const peak = days.length ? Math.max(...days.map((d) => d.contributionCount)) : 0;
  const peakDay = peak > 0 ? days.find((d) => d.contributionCount === peak) : null;

  const title = `last ${days.length} days`;
  const rangeText =
    days.length > 0
      ? `${formatShortDate(days[0].date)} to ${formatShortDate(days[days.length - 1].date)}`
      : "no date range";
  const summaryText =
    peak > 0 && peakDay
      ? `${sumWindow} / ${days.length}d  ·  peak ${peak} (${formatShortDate(peakDay.date)})  ·  ${totalYear.toLocaleString("en-US")} / yr`
      : `0 / ${days.length}d  ·  ${totalYear.toLocaleString("en-US")} / yr`;
  const desc = `${username} recorded ${sumWindow} GitHub contributions from ${rangeText}, with a total of ${totalYear} over the past year.${
    peak > 0 && peakDay ? ` Peak day was ${peakDay.date} with ${peak} contributions.` : ""
  }`;

  const headerMarkup = `
  <text x="28" y="34" class="serif-title">${escapeXml(title)}</text>
  <text x="${width - 28}" y="34" text-anchor="end" class="meta">${escapeXml(summaryText)}</text>`;

  // Explicit empty state (R-27) when zero activity occurred in the window
  if (days.length === 0 || sumWindow === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="chart-title chart-desc">
  <title id="chart-title">${escapeXml(title)}</title>
  <desc id="chart-desc">${escapeXml(desc)}</desc>
  <style>
    .serif-title { font-family: Georgia, "Times New Roman", serif; font-style: italic; fill: ${theme.ink}; font-size: 15px; font-weight: 400; }
    .meta { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: ${theme.muted}; font-size: 11.5px; }
  </style>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="${theme.bg}" stroke="${theme.border}" />
${headerMarkup}
  <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${width - pad.right}" y2="${pad.top + plotH}" stroke="${theme.baseline}" stroke-width="1" />
  <text x="${width / 2}" y="${pad.top + plotH / 2 + 4}" text-anchor="middle" class="meta">No public contributions recorded between ${escapeXml(rangeText)}.</text>
</svg>
`;
  }

  const { yMax, step } = niceYAxis(peak);
  const xAt = (i) =>
    days.length === 1
      ? pad.left + plotW / 2
      : pad.left + (i / (days.length - 1)) * plotW;
  const yAt = (v) => pad.top + plotH - (v / yMax) * plotH;

  const points = days.map((d, i) => ({
    x: xAt(i),
    y: yAt(d.contributionCount),
    date: d.date,
    dayLabel: String(Number(d.date.slice(8, 10))),
    count: d.contributionCount,
  }));

  const linePath = buildMonotonePath(points);
  const baseY = (pad.top + plotH).toFixed(2);
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(2)} ${baseY} L ${points[0].x.toFixed(2)} ${baseY} Z`;

  const hGrid = [];
  const yLabels = [];
  for (let v = 0; v <= yMax; v += step) {
    const y = yAt(v).toFixed(2);
    const isBase = v === 0;
    hGrid.push(
      `    <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="${isBase ? theme.baseline : theme.grid}" stroke-width="1" />`
    );
    yLabels.push(
      `    <text x="${pad.left - 12}" y="${(yAt(v) + 3.5).toFixed(2)}" text-anchor="end" class="tick">${v}</text>`
    );
  }

  const monthStartIdx = new Set(
    points.map((p, i) => (p.dayLabel === "1" ? i : -1)).filter((i) => i >= 0)
  );
  const xLabels = [];
  points.forEach((p, i) => {
    const isMonthStart = monthStartIdx.has(i);
    const nearWide =
      !isMonthStart &&
      (monthStartIdx.has(i - 1) || monthStartIdx.has(i + 1) || i === 1);
    if (isMonthStart || i === 0 || (!nearWide && (i % 4 === 0 || i === points.length - 1))) {
      const labelText = isMonthStart || i === 0 ? formatShortDate(p.date) : p.dayLabel;
      xLabels.push(
        `    <text x="${p.x.toFixed(2)}" y="${pad.top + plotH + 22}" text-anchor="middle" class="${isMonthStart ? "tick-strong" : "tick"}">${escapeXml(labelText)}</text>`
      );
    }
  });

  const peakIdx = points.findIndex((p) => p.count === peak);
  const peakPt = peakIdx >= 0 ? points[peakIdx] : null;
  const peakStem = peakPt
    ? `    <line x1="${peakPt.x.toFixed(2)}" y1="${peakPt.y.toFixed(2)}" x2="${peakPt.x.toFixed(2)}" y2="${baseY}" stroke="${theme.accent}" stroke-width="1" stroke-dasharray="2 3" opacity="0.55" />`
    : "";

  const dots = points.map((p, i) => {
    const tip = `${p.date}: ${p.count} contribution${p.count === 1 ? "" : "s"}`;
    if (i === peakIdx) {
      const labelY = Math.max(pad.top + 8, p.y - 10);
      return [
        `    <circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="4" fill="${theme.accent}" stroke="${theme.bg}" stroke-width="1.5"><title>${escapeXml(tip)}</title></circle>`,
        `    <text x="${p.x.toFixed(2)}" y="${labelY.toFixed(2)}" text-anchor="middle" class="peak-label">${p.count}</text>`,
      ].join("\n");
    }
    if (p.count > 0) {
      return `    <circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="2.2" fill="${theme.ink}"><title>${escapeXml(tip)}</title></circle>`;
    }
    return `    <circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="1.4" fill="${theme.zeroDotFill}" stroke="${theme.zeroDotStroke}" stroke-width="0.9"><title>${escapeXml(tip)}</title></circle>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="chart-title chart-desc">
  <title id="chart-title">${escapeXml(title)}</title>
  <desc id="chart-desc">${escapeXml(desc)}</desc>
  <defs>
    <clipPath id="plotClip">
      <rect x="${pad.left - 2}" y="${pad.top - 4}" width="${plotW + 4}" height="${plotH + 6}" />
    </clipPath>
    <style>
      .serif-title { font-family: Georgia, "Times New Roman", serif; font-style: italic; fill: ${theme.ink}; font-size: 15px; font-weight: 400; }
      .meta { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: ${theme.muted}; font-size: 11px; }
      .tick { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: ${theme.muted}; font-size: 10.5px; }
      .tick-strong { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: ${theme.ink}; font-size: 10.5px; font-weight: 600; }
      .peak-label { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: ${theme.accent}; font-size: 10.5px; font-weight: 700; }
    </style>
  </defs>

  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="${theme.bg}" stroke="${theme.border}" />
${headerMarkup}

  <g>
${hGrid.join("\n")}
${peakStem}
  </g>

  <g>
${yLabels.join("\n")}
${xLabels.join("\n")}
  </g>

  <g clip-path="url(#plotClip)">
    <path d="${areaPath}" fill="${theme.ink}" fill-opacity="${theme.areaOpacity}" />
    <path d="${linePath}" fill="none" stroke="${theme.ink}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" />
  </g>

  <g>
${dots.join("\n")}
  </g>
</svg>
`;
}

const data = await fetchCalendar();
mkdirSync(outDir, { recursive: true });
for (const [mode, theme] of Object.entries(THEMES)) {
  const outPath = join(outDir, theme.file);
  writeFileSync(outPath, renderSvg(data, theme), "utf8");
  console.log(`Generated ${outPath} (${mode}, ${data.days.length}d, year=${data.totalYear})`);
}
