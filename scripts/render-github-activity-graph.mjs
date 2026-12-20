import fs from "node:fs/promises";

const darkOutputPath = process.argv[2] ?? "assets/github-activity-graph.svg";
const lightOutputPath = process.argv[3] ?? "assets/github-activity-graph-light.svg";
const username = process.argv[4] ?? "anishpal2235";
const today = new Date();
const todayString = today.toISOString().slice(0, 10);

const themes = {
  dark: {
    background: "#1a1b27",
    border: "#30363d",
    borderOpacity: "0.75",
    grid: "#262b38",
    title: "#bf91f3",
    line: "#58a6ff",
    areaTop: "#58a6ff",
    areaTopOpacity: "0.28",
    areaBottomOpacity: "0.02",
    point: "#70a5fd",
    peak: "#38bdae",
    text: "#c9d1d9",
    muted: "#8b949e",
  },
  light: {
    background: "#ffffff",
    border: "#d0d7de",
    borderOpacity: "1",
    grid: "#eaeef2",
    title: "#8250df",
    line: "#0969da",
    areaTop: "#0969da",
    areaTopOpacity: "0.20",
    areaBottomOpacity: "0.01",
    point: "#0969da",
    peak: "#1a7f37",
    text: "#1f2328",
    muted: "#57606a",
  },
};

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function stripHtml(value) {
  return value
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&nbsp;", " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatShortDate(iso) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`Request failed for ${url}: ${response.status}`);
  return response.json();
}

async function fetchYearGraphql(year) {
  const query = `
    query ContributionCalendar($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          contributionCalendar {
            weeks {
              contributionDays {
                contributionCount
                date
              }
            }
          }
        }
      }
    }
  `;
  const endDate = year === today.getUTCFullYear() ? todayString : `${year}-12-31`;
  const data = await fetchJson("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "github-activity-graph-generator",
    },
    body: JSON.stringify({
      query,
      variables: {
        login: username,
        from: `${year}-01-01T00:00:00Z`,
        to: `${endDate}T23:59:59Z`,
      },
    }),
  });
  if (data.errors?.length) throw new Error(data.errors.map((e) => e.message).join("; "));
  const calendar = data.data?.user?.contributionsCollection?.contributionCalendar;
  if (!calendar) throw new Error(`No contribution calendar for ${year}`);
  return calendar.weeks.flatMap((week) => week.contributionDays);
}

async function fetchYearHtml(year) {
  const url = `https://github.com/users/${username}/contributions?from=${year}-01-01&to=${year}-12-31`;
  const response = await fetch(url, { headers: { "User-Agent": "github-activity-graph-generator" } });
  if (!response.ok) throw new Error(`Request failed for ${url}: ${response.status}`);
  const html = await response.text();
  const days = [];
  const dayPattern = /<td\b([^>]*)class="ContributionCalendar-day"[^>]*><\/td>\s*<tool-tip\b[^>]*>([\s\S]*?)<\/tool-tip>/g;
  for (const match of html.matchAll(dayPattern)) {
    const date = match[1].match(/data-date="(\d{4}-\d{2}-\d{2})"/)?.[1];
    if (!date || date > todayString || !date.startsWith(`${year}-`)) continue;
    const label = stripHtml(match[2]);
    const contributionCount = Number(label.match(/([\d,]+) contributions?/)?.[1].replaceAll(",", "") ?? 0);
    days.push({ date, contributionCount });
  }
  return days;
}

async function fetchTrailing12MonthBuckets() {
  const currentYear = today.getUTCFullYear();
  const currentMonth = today.getUTCMonth();
  const years = [currentYear - 1, currentYear];

  let results;
  if (process.env.GITHUB_TOKEN) {
    try {
      results = await Promise.all(years.map((y) => fetchYearGraphql(y)));
    } catch (error) {
      console.warn(`GraphQL fallback to HTML: ${error.message}`);
      results = await Promise.all(years.map((y) => fetchYearHtml(y)));
    }
  } else {
    results = await Promise.all(years.map((y) => fetchYearHtml(y)));
  }

  const byMonth = new Map();
  for (const day of results.flat()) {
    const ym = day.date.slice(0, 7);
    byMonth.set(ym, (byMonth.get(ym) ?? 0) + day.contributionCount);
  }

  const buckets = [];
  for (let i = 11; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(currentYear, currentMonth - i, 1));
    const ym = d.toISOString().slice(0, 7);
    const label = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(d);
    buckets.push({ ym, label, count: byMonth.get(ym) ?? 0 });
  }
  return buckets;
}

function buildSmoothPath(points, minY, maxY) {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  const clamp = (v) => Math.min(maxY, Math.max(minY, v));
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.count === 0 && p2.count === 0 ? maxY : clamp(p1.y + (p2.y - p0.y) / 6);
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p1.count === 0 && p2.count === 0 ? maxY : clamp(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function renderGraph(buckets, themeName) {
  const t = themes[themeName];
  const W = 990;
  const H = 250;
  const padL = 56;
  const padR = 32;
  const padT = 62;
  const padB = 48;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const total12m = buckets.reduce((s, b) => s + b.count, 0);
  const rawMax = Math.max(...buckets.map((b) => b.count), 4);
  const yMax = Math.ceil(rawMax / 4) * 4;
  const yMin = 0;
  const ySteps = 4;

  const points = buckets.map((b, i) => {
    const x = padL + (plotW * i) / (buckets.length - 1);
    const y = padT + plotH - ((b.count - yMin) / (yMax - yMin)) * plotH;
    return { x, y: Math.min(padT + plotH, Math.max(padT, y)), ...b };
  });

  const peak = points.reduce((best, p) => (p.count >= best.count ? p : best), points[0]);
  const baseY = padT + plotH;
  const linePath = buildSmoothPath(points, padT, baseY);
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L ${points[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`;

  const gridLines = Array.from({ length: ySteps + 1 }, (_, i) => {
    const val = Math.round((yMax / ySteps) * i);
    const y = baseY - (plotH * i) / ySteps;
    return `
    <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="${t.grid}" stroke-width="1"/>
    <text x="${padL - 12}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="${t.muted}" font-family="'Segoe UI', Ubuntu, Sans-Serif" font-size="11">${val}</text>`;
  }).join("");

  const xLabels = points.map((p) => `
    <text x="${p.x.toFixed(1)}" y="${H - 20}" text-anchor="middle" fill="${t.muted}" font-family="'Segoe UI', Ubuntu, Sans-Serif" font-size="11.5">${escapeXml(p.label)}</text>`).join("");

  const dots = points.map((p) => {
    const isPeak = p.ym === peak.ym && p.count > 0;
    const fill = isPeak ? t.peak : t.point;
    const r = isPeak ? 5 : 3.4;
    return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}" fill="${fill}" stroke="${t.background}" stroke-width="1.8"/>`;
  }).join("");

  const peakBadge = peak.count > 0 ? `
    <g transform="translate(${peak.x.toFixed(1)} ${(peak.y - 16).toFixed(1)})">
      <text x="0" y="0" text-anchor="middle" fill="${t.peak}" font-family="'Segoe UI', Ubuntu, Sans-Serif" font-size="11" font-weight="700">${peak.count} (${escapeXml(peak.label)})</text>
    </g>` : "";

  const gradId = `areaGrad-${themeName}`;
  const clipId = `plotClip-${themeName}`;

  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">${escapeXml(username)} 12-month contribution graph</title>
  <desc id="desc">${total12m} contributions over the trailing 12 months.</desc>
  <defs>
    <linearGradient id="${gradId}" x1="0" y1="${padT}" x2="0" y2="${baseY}" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${t.areaTop}" stop-opacity="${t.areaTopOpacity}"/>
      <stop offset="100%" stop-color="${t.areaTop}" stop-opacity="${t.areaBottomOpacity}"/>
    </linearGradient>
    <clipPath id="${clipId}">
      <rect x="${padL - 8}" y="${padT - 10}" width="${plotW + 16}" height="${plotH + 18}"/>
    </clipPath>
  </defs>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="6" fill="${t.background}" stroke="${t.border}" stroke-opacity="${t.borderOpacity}"/>
  <text x="28" y="34" fill="${t.title}" font-family="'Segoe UI', Ubuntu, Sans-Serif" font-size="15.5" font-weight="700">Contribution Activity · Last 12 Months</text>
  <text x="${W - 28}" y="34" text-anchor="end" fill="${t.muted}" font-family="'Segoe UI', Ubuntu, Sans-Serif" font-size="12">${total12m.toLocaleString("en-US")} contributions · Updated ${escapeXml(formatShortDate(todayString))}</text>
  ${gridLines}
  <g clip-path="url(#${clipId})">
    <path d="${areaPath}" fill="url(#${gradId})"/>
    <path d="${linePath}" stroke="${t.line}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </g>
  ${dots}
  ${peakBadge}
  ${xLabels}
</svg>
`;
}

async function main() {
  const buckets = await fetchTrailing12MonthBuckets();
  await Promise.all([
    fs.writeFile(darkOutputPath, renderGraph(buckets, "dark"), "utf8"),
    fs.writeFile(lightOutputPath, renderGraph(buckets, "light"), "utf8"),
  ]);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
