import fs from "node:fs/promises";

const outputPath = process.argv[2] ?? "assets/github-stats.svg";
const username = process.argv[3] ?? "anishpal2235";
const colorMode = process.argv[4] ?? "dark";
const statsYear = new Date().getUTCFullYear();
const today = new Date();
const todayString = today.toISOString().slice(0, 10);

const themes = {
  dark: {
    background: "#1a1b27",
    cardStroke: "#30363d",
    cardStrokeOpacity: "0.75",
    divider: "#30363d",
    title: "#bf91f3",
    value: "#70a5fd",
    label: "#38bdae",
    muted: "#8b949e",
    track: "#21262d",
    langPalette: ["#58a6ff", "#bf91f3", "#38bdae", "#f0883e"],
  },
  light: {
    background: "#ffffff",
    cardStroke: "#d0d7de",
    cardStrokeOpacity: "1",
    divider: "#d8dee4",
    title: "#8250df",
    value: "#0969da",
    label: "#1a7f37",
    muted: "#57606a",
    track: "#eaeef2",
    langPalette: ["#0969da", "#8250df", "#1a7f37", "#bc4c00"],
  },
};

function shortLangName(name) {
  if (name === "Jupyter Notebook") return "Notebook";
  if (name === "JavaScript") return "JS";
  return name;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-US").format(value);
}

function stripHtml(value) {
  return value
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&nbsp;", " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchJson(url, options = {}) {
  const headers = {
    "User-Agent": "github-pulse-generator",
    Accept: options.accept ?? "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(options.headers ?? {}),
  };

  if (process.env.GITHUB_TOKEN && !headers.Authorization) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    throw new Error(`Request failed for ${url}: ${response.status}`);
  }
  return response.json();
}

async function fetchYearContributionsGraphql(year) {
  const query = `
    query YearContribs($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          contributionCalendar {
            totalContributions
          }
        }
      }
    }
  `;
  const data = await fetchJson("https://api.github.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query,
      variables: {
        login: username,
        from: `${year}-01-01T00:00:00Z`,
        to: `${todayString}T23:59:59Z`,
      },
    }),
  });
  if (data.errors?.length) {
    throw new Error(data.errors.map((e) => e.message).join("; "));
  }
  return data.data?.user?.contributionsCollection?.contributionCalendar?.totalContributions ?? 0;
}

async function fetchYearContributionsHtml(year) {
  const url = `https://github.com/users/${username}/contributions?from=${year}-01-01&to=${year}-12-31`;
  const response = await fetch(url, { headers: { "User-Agent": "github-pulse-generator" } });
  if (!response.ok) throw new Error(`Request failed for ${url}: ${response.status}`);
  const htmlText = await response.text();
  let sum = 0;
  const dayPattern = /<td\b([^>]*)class="ContributionCalendar-day"[^>]*><\/td>\s*<tool-tip\b[^>]*>([\s\S]*?)<\/tool-tip>/g;
  for (const match of htmlText.matchAll(dayPattern)) {
    const date = match[1].match(/data-date="(\d{4}-\d{2}-\d{2})"/)?.[1];
    if (!date || date > todayString || !date.startsWith(`${year}-`)) continue;
    const label = stripHtml(match[2]);
    sum += Number(label.match(/([\d,]+) contributions?/)?.[1].replaceAll(",", "") ?? 0);
  }
  return sum;
}

async function fetchYearContributions(year) {
  if (process.env.GITHUB_TOKEN) {
    try {
      return await fetchYearContributionsGraphql(year);
    } catch (error) {
      console.warn(`GraphQL year total failed; falling back to HTML: ${error.message}`);
    }
  }
  return fetchYearContributionsHtml(year);
}

async function fetchLanguageMix(repos) {
  const owned = repos.filter((repo) => !repo.fork);
  const totals = new Map();
  const results = await Promise.allSettled(
    owned.map((repo) => fetchJson(repo.languages_url)),
  );
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const [lang, bytes] of Object.entries(result.value)) {
      totals.set(lang, (totals.get(lang) ?? 0) + bytes);
    }
  }
  const grandTotal = [...totals.values()].reduce((sum, n) => sum + n, 0);
  if (grandTotal === 0) return [];
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([name, bytes]) => ({
      name: shortLangName(name),
      pct: (bytes / grandTotal) * 100,
    }));
}

function renderMetric({ centerX, value, label, delay, theme }) {
  return `
    <g transform="translate(${centerX} 0)">
      <text
        x="0"
        y="95"
        text-anchor="middle"
        fill="${theme.value}"
        font-family="'Segoe UI', Ubuntu, Sans-Serif"
        font-size="29"
        font-weight="700"
        style="animation: stat-pop 0.6s ease-out both ${delay}s"
      >${escapeXml(formatNumber(value))}</text>
      <text
        x="0"
        y="119"
        text-anchor="middle"
        fill="${theme.label}"
        font-family="'Segoe UI', Ubuntu, Sans-Serif"
        font-size="12.5"
        font-weight="500"
        style="animation: fade-in-up 0.5s ease-out both ${(delay + 0.1).toFixed(2)}s"
      >${escapeXml(label)}</text>
    </g>`;
}

function renderLanguageBar(langs, theme) {
  if (langs.length === 0) return "";
  const barX = 28;
  const barY = 152;
  const barW = 439;
  const barH = 6;
  const shownSum = langs.reduce((s, l) => s + l.pct, 0);
  const scale = shownSum > 0 ? barW / shownSum : 0;

  let cursor = barX;
  const segments = langs.map((lang, i) => {
    const w = Math.max(4, lang.pct * scale);
    const x = cursor;
    cursor += w;
    return `<rect x="${x.toFixed(1)}" y="${barY}" width="${w.toFixed(1)}" height="${barH}" fill="${theme.langPalette[i % theme.langPalette.length]}"/>`;
  }).join("");

  const slotW = barW / langs.length;
  const legend = langs.map((lang, i) => {
    const labelStr = `${lang.name} ${lang.pct.toFixed(1)}%`;
    const estW = labelStr.length * 5.9 + 11;
    const cx = barX + slotW * i + slotW / 2;
    const dotX = -estW / 2 + 3.5;
    const color = theme.langPalette[i % theme.langPalette.length];
    return `
      <g transform="translate(${cx.toFixed(1)} 176)">
        <circle cx="${dotX.toFixed(1)}" cy="-3.5" r="3.5" fill="${color}"/>
        <text x="${(dotX + 7.5).toFixed(1)}" y="0" fill="${theme.muted}" font-family="'Segoe UI', Ubuntu, Sans-Serif" font-size="11">${escapeXml(labelStr)}</text>
      </g>`;
  }).join("");

  return `
  <line x1="28" y1="138" x2="467" y2="138" stroke="${theme.divider}" stroke-width="1"/>
  <clipPath id="lang-bar-clip"><rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="3"/></clipPath>
  <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="3" fill="${theme.track}"/>
  <g clip-path="url(#lang-bar-clip)">${segments}</g>
  ${legend}`;
}

async function main() {
  const theme = themes[colorMode] ?? themes.dark;
  const commitSearchUrl = new URL("https://api.github.com/search/commits");
  commitSearchUrl.searchParams.set(
    "q",
    `author:${username} author-date:${statsYear}-01-01..${statsYear}-12-31`,
  );
  commitSearchUrl.searchParams.set("per_page", "100");

  const [user, repos, commitSearch, yearlyContributions] = await Promise.all([
    fetchJson(`https://api.github.com/users/${username}`),
    fetchJson(`https://api.github.com/users/${username}/repos?per_page=100&sort=updated`),
    fetchJson(commitSearchUrl.toString(), { accept: "application/vnd.github.cloak-preview+json" }),
    fetchYearContributions(statsYear),
  ]);

  const langs = await fetchLanguageMix(repos);
  const publicRepos = user.public_repos ?? repos.filter((repo) => !repo.fork).length;
  const displayName = user.name || user.login;
  const contributedRepos = new Set(
    (commitSearch.items ?? []).map((item) => item.repository?.full_name).filter(Boolean),
  ).size;

  // Tip: to show stars instead of public repos, replace publicRepos below with:
  // const totalStars = repos.filter((r) => !r.fork).reduce((sum, r) => sum + r.stargazers_count, 0);
  const svg = `<svg width="495" height="195" viewBox="0 0 495 195" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">${escapeXml(displayName)} GitHub stats</title>
  <desc id="desc">Self-hosted ${escapeXml(colorMode)} GitHub stats and language breakdown for ${escapeXml(displayName)}.</desc>
  <style>
    @keyframes fade-in-up {
      0% { opacity: 0.9; transform: translateY(4px); }
      100% { opacity: 1; transform: translateY(0); }
    }
    @keyframes stat-pop {
      0% { opacity: 0.92; transform: translateY(4px) scale(0.98); }
      100% { opacity: 1; transform: translateY(0) scale(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      * { animation: none !important; opacity: 1 !important; transform: none !important; }
    }
  </style>
  <rect stroke="${theme.cardStroke}" stroke-opacity="${theme.cardStrokeOpacity}" fill="${theme.background}" rx="6" x="0.5" y="0.5" width="494" height="194"/>
  <line x1="165" y1="52" x2="165" y2="128" stroke="${theme.divider}" stroke-width="1"/>
  <line x1="330" y1="52" x2="330" y2="128" stroke="${theme.divider}" stroke-width="1"/>
  <text
    x="247.5"
    y="34"
    text-anchor="middle"
    fill="${theme.title}"
    font-family="'Segoe UI', Ubuntu, Sans-Serif"
    font-size="15.5"
    font-weight="700"
    style="animation: fade-in-up 0.45s ease-out both 0.08s"
  >GitHub Pulse</text>
  ${renderMetric({ centerX: 82.5, value: publicRepos, label: "Public Repos", delay: 0.2, theme })}
  ${renderMetric({ centerX: 247.5, value: yearlyContributions, label: `${statsYear} Contributions`, delay: 0.36, theme })}
  ${renderMetric({ centerX: 412.5, value: contributedRepos, label: "Contributed To", delay: 0.52, theme })}
  ${renderLanguageBar(langs, theme)}
</svg>
`;

  await fs.writeFile(outputPath, svg, "utf8");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
