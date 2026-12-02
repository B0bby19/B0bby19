// Shows the languages you are using RIGHT NOW, based on your most recently
// updated GitHub repos, and writes them into README.md between
// <!-- SKILLS:START --> and <!-- SKILLS:END -->.

import { readFile, writeFile } from "node:fs/promises";

const USER = process.env.GH_USER || "B0bby19";
const TOKEN = process.env.GH_TOKEN || "";
const TOP_N = Number(process.env.TOP_N || 6);
const MONTHS = Number(process.env.RECENT_MONTHS || 6);   // only repos you pushed to in the last 6 months
const HALF_LIFE_DAYS = Number(process.env.HALF_LIFE_DAYS || 45); // newer pushes count more
const IGNORE = new Set(["XSLT", "Dockerfile", "Makefile", "Procfile", "Batchfile", "PowerShell",
  "Hack", "Roff", "Jupyter Notebook", "Smarty", "Twig", "Less", "SCSS"]);

async function gh(path) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "profile-language-updater",
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
  return res.json();
}

async function listRepos() {
  const own = process.env.USE_AUTH_REPOS === "true";
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await gh(own
      ? `/user/repos?affiliation=owner&sort=pushed&per_page=100&page=${page}`
      : `/users/${USER}/repos?type=owner&sort=pushed&per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all
    .filter((r) => !r.fork && !r.archived && r.name.toLowerCase() !== USER.toLowerCase())
    .sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at));
}

export async function buildSection() {
  const repos = await listRepos();
  const now = Date.now();
  const cutoff = now - MONTHS * 30 * 864e5;
  let recent = repos.filter((r) => new Date(r.pushed_at) >= cutoff);
  if (recent.length === 0) recent = repos.slice(0, 5); // nothing recent: use the 5 latest

  const score = {};
  for (const repo of recent) {
    const langs = await gh(`/repos/${repo.full_name}/languages`);
    if (langs.Blade) { langs.PHP = (langs.PHP || 0) + langs.Blade; delete langs.Blade; }
    for (const k of Object.keys(langs)) if (IGNORE.has(k)) delete langs[k];
    const total = Object.values(langs).reduce((a, b) => a + b, 0);
    if (!total) continue;
    // Each repo counts by how recently you worked on it, not by how big it is.
    const ageDays = (now - new Date(repo.pushed_at)) / 864e5;
    const weight = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    for (const [name, bytes] of Object.entries(langs)) {
      score[name] = (score[name] || 0) + (bytes / total) * weight;
    }
  }

  let top = Object.entries(score).sort((a, b) => b[1] - a[1]).slice(0, TOP_N);
  const sum = top.reduce((a, [, v]) => a + v, 0) || 1;
  top = top.map(([name, v]) => [name, (v / sum) * 100]).filter(([, p]) => p >= 1);

  const width = Math.max(...top.map(([n]) => n.length), 4);
  const bar = (p) => { const f = Math.round(p / 4); return "█".repeat(f) + "░".repeat(25 - f); };
  const rows = top.map(([n, p]) => `${n.padEnd(width)}  ${bar(p)}  ${p.toFixed(1).padStart(5)} %`).join("\n");

  return `<h2>💻 Most Used Languages</h2>

\`\`\`text
${rows}
\`\`\``;
}

async function main() {
  const readme = await readFile("README.md", "utf8");
  const START = "<!-- SKILLS:START -->", END = "<!-- SKILLS:END -->";
  const i = readme.indexOf(START), j = readme.indexOf(END);
  if (i < 0 || j < 0) throw new Error("README.md needs the SKILLS:START / SKILLS:END markers");
  const next = `${readme.slice(0, i + START.length)}\n${await buildSection()}\n${readme.slice(j)}`;
  if (next === readme) return console.log("No changes.");
  await writeFile("README.md", next);
  console.log("README updated.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
