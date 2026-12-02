// Auto-detects languages & skills from your GitHub repos and rewrites the
// section of README.md between <!-- SKILLS:START --> and <!-- SKILLS:END -->.
// Runs in GitHub Actions (Node 20+, no dependencies).

import { readFile, writeFile } from "node:fs/promises";

const USER = process.env.GH_USER || "B0bby19";
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
const README = process.env.README_PATH || "README.md";
const TOP_N = Number(process.env.TOP_N || 6);
const INCLUDE_FORKS = process.env.INCLUDE_FORKS === "true";
// Repos to skip (comma separated). The profile repo itself is skipped by default.
const SKIP_REPOS = new Set(
  (process.env.SKIP_REPOS || USER).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
);
// Linguist "languages" that are really noise.
const IGNORE_LANGS = new Set(
  (process.env.IGNORE_LANGS ||
    "Dockerfile,Makefile,Procfile,Batchfile,PowerShell,Hack,Roff,Jupyter Notebook")
    .split(",").map((s) => s.trim())
);

// ---------- language / skill metadata ----------
// name -> [skillicons id, badge colour, simple-icons logo, logo colour]
const LANGS = {
  PHP: ["php", "777BB4", "php", "white"],
  Blade: ["laravel", "FF2D20", "laravel", "white"],
  JavaScript: ["js", "F7DF1E", "javascript", "black"],
  TypeScript: ["ts", "3178C6", "typescript", "white"],
  HTML: ["html", "E34F26", "html5", "white"],
  CSS: ["css", "1572B6", "css3", "white"],
  SCSS: ["sass", "CC6699", "sass", "white"],
  Sass: ["sass", "CC6699", "sass", "white"],
  Python: ["py", "3776AB", "python", "white"],
  Java: ["java", "ED8B00", "openjdk", "white"],
  Kotlin: ["kotlin", "7F52FF", "kotlin", "white"],
  C: ["c", "A8B9CC", "c", "black"],
  "C++": ["cpp", "00599C", "cplusplus", "white"],
  "C#": ["cs", "512BD4", "dotnet", "white"],
  Go: ["go", "00ADD8", "go", "white"],
  Rust: ["rust", "000000", "rust", "white"],
  Ruby: ["ruby", "CC342D", "ruby", "white"],
  Dart: ["dart", "0175C2", "dart", "white"],
  Swift: ["swift", "F05138", "swift", "white"],
  Shell: ["bash", "4EAA25", "gnubash", "white"],
  Vue: ["vue", "4FC08D", "vuedotjs", "white"],
  Svelte: ["svelte", "FF3E00", "svelte", "white"],
  TSQL: ["mysql", "4479A1", "mysql", "white"],
  PLpgSQL: ["postgres", "4169E1", "postgresql", "white"],
  Lua: ["lua", "2C2D72", "lua", "white"],
  R: ["r", "276DC3", "r", "white"],
};

// Frameworks / tools detected from files in each repo.
// id -> [label, skillicons id, colour, logo, logo colour]
const SKILLS = {
  laravel: ["Laravel", "laravel", "FF2D20", "laravel", "white"],
  symfony: ["Symfony", "symfony", "000000", "symfony", "white"],
  wordpress: ["WordPress", "wordpress", "21759B", "wordpress", "white"],
  mysql: ["MySQL", "mysql", "4479A1", "mysql", "white"],
  postgres: ["PostgreSQL", "postgres", "4169E1", "postgresql", "white"],
  mongodb: ["MongoDB", "mongodb", "47A248", "mongodb", "white"],
  tailwind: ["Tailwind CSS", "tailwind", "06B6D4", "tailwindcss", "white"],
  bootstrap: ["Bootstrap", "bootstrap", "7952B3", "bootstrap", "white"],
  react: ["React", "react", "20232A", "react", "61DAFB"],
  nextjs: ["Next.js", "nextjs", "000000", "nextdotjs", "white"],
  vue: ["Vue", "vue", "4FC08D", "vuedotjs", "white"],
  nuxt: ["Nuxt", "nuxtjs", "00DC82", "nuxtdotjs", "white"],
  svelte: ["Svelte", "svelte", "FF3E00", "svelte", "white"],
  angular: ["Angular", "angular", "DD0031", "angular", "white"],
  jquery: ["jQuery", "jquery", "0769AD", "jquery", "white"],
  alpine: ["Alpine.js", null, "8BC0D0", "alpinedotjs", "black"],
  livewire: ["Livewire", null, "4E56A6", "livewire", "white"],
  inertia: ["Inertia", null, "9553E9", "inertia", "white"],
  vite: ["Vite", "vite", "646CFF", "vite", "white"],
  node: ["Node.js", "nodejs", "339933", "nodedotjs", "white"],
  express: ["Express", "express", "000000", "express", "white"],
  django: ["Django", "django", "092E20", "django", "white"],
  flask: ["Flask", "flask", "000000", "flask", "white"],
  docker: ["Docker", "docker", "2496ED", "docker", "white"],
  firebase: ["Firebase", "firebase", "FFCA28", "firebase", "black"],
  git: ["Git", "git", "F05032", "git", "white"],
};

// ---------- GitHub API ----------
async function gh(path, { raw = false, allow404 = false } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: raw ? "application/vnd.github.raw" : "application/vnd.github+json",
      "User-Agent": "profile-skills-updater",
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    },
  });
  if (allow404 && (res.status === 404 || res.status === 409)) return null; // 409 = empty repo
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}: ${await res.text()}`);
  return raw ? res.text() : res.json();
}

async function listRepos() {
  // With a personal token (GH_PAT) we can also see private repos via /user/repos.
  const own = process.env.USE_AUTH_REPOS === "true";
  const repos = [];
  for (let page = 1; ; page++) {
    const batch = own
      ? await gh(`/user/repos?affiliation=owner&per_page=100&page=${page}`)
      : await gh(`/users/${USER}/repos?type=owner&per_page=100&page=${page}`);
    repos.push(...batch);
    if (batch.length < 100) break;
  }
  return repos.filter(
    (r) =>
      (INCLUDE_FORKS || !r.fork) &&
      !r.archived &&
      !SKIP_REPOS.has(r.name.toLowerCase())
  );
}

async function detectSkills(repo, langs) {
  const found = new Set();
  const root = (await gh(`/repos/${repo.full_name}/contents`, { allow404: true })) || [];
  const names = new Set(root.map((f) => f.name.toLowerCase()));
  const read = (f) => gh(`/repos/${repo.full_name}/contents/${f}`, { raw: true, allow404: true });

  if (names.has("composer.json")) {
    const txt = (await read("composer.json")) || "";
    if (/laravel\/framework/.test(txt)) found.add("laravel");
    if (/symfony\/framework-bundle/.test(txt)) found.add("symfony");
    if (/livewire\/livewire/.test(txt)) found.add("livewire");
    if (/inertiajs\/inertia-laravel/.test(txt)) found.add("inertia");
  }
  if (names.has("artisan")) found.add("laravel");
  if (names.has("wp-config.php") || names.has("wp-content") || names.has("wp-config-sample.php"))
    found.add("wordpress");

  if (names.has("package.json")) {
    const txt = (await read("package.json")) || "";
    let deps = {};
    try {
      const p = JSON.parse(txt);
      deps = { ...p.dependencies, ...p.devDependencies };
    } catch {}
    const has = (d) => Object.prototype.hasOwnProperty.call(deps, d);
    if (has("tailwindcss") || has("@tailwindcss/vite")) found.add("tailwind");
    if (has("bootstrap")) found.add("bootstrap");
    if (has("react")) found.add("react");
    if (has("next")) found.add("nextjs");
    if (has("vue")) found.add("vue");
    if (has("nuxt")) found.add("nuxt");
    if (has("svelte")) found.add("svelte");
    if (has("@angular/core")) found.add("angular");
    if (has("jquery")) found.add("jquery");
    if (has("alpinejs")) found.add("alpine");
    if (has("@inertiajs/vue3") || has("@inertiajs/react")) found.add("inertia");
    if (has("vite")) found.add("vite");
    if (has("express")) found.add("express");
    if (has("mongoose") || has("mongodb")) found.add("mongodb");
    if (has("mysql") || has("mysql2")) found.add("mysql");
    if (has("pg")) found.add("postgres");
    if (has("firebase")) found.add("firebase");
    if (!has("react") && !has("vue") && !has("vite") && (has("express") || names.has("server.js")))
      found.add("node");
  }
  if ([...names].some((n) => /^tailwind\.config\.(js|cjs|mjs|ts)$/.test(n))) found.add("tailwind");

  if (names.has("requirements.txt") || names.has("pyproject.toml")) {
    const txt = ((await read("requirements.txt")) || "") + ((await read("pyproject.toml")) || "");
    if (/django/i.test(txt)) found.add("django");
    if (/flask/i.test(txt)) found.add("flask");
  }
  if (names.has("manage.py")) found.add("django");
  if (names.has("dockerfile") || names.has("docker-compose.yml") || names.has("compose.yaml"))
    found.add("docker");

  // Databases from config / SQL files
  if (names.has(".env.example")) {
    const env = (await read(".env.example")) || "";
    const m = env.match(/DB_CONNECTION=(\w+)/);
    if (m && /mysql|mariadb/i.test(m[1])) found.add("mysql");
    if (m && /pgsql/i.test(m[1])) found.add("postgres");
  }
  if ([...names].some((n) => n.endsWith(".sql")) && langs.PHP) found.add("mysql");

  return found;
}

// ---------- rendering ----------
const enc = encodeURIComponent;
const badge = (label, color, logo, logoColor) =>
  `<img src="https://img.shields.io/badge/${enc(label.replace(/-/g, "--").replace(/_/g, "__"))}-${color}?style=for-the-badge${logo ? `&logo=${logo}&logoColor=${logoColor}` : ""}" alt="${label}" />`;

const bar = (pct, width = 25) => {
  const full = Math.round((pct / 100) * width);
  return "█".repeat(full) + "░".repeat(width - full);
};

function render({ top, skills, repoCount, date }) {
  const icons = [...new Set(top.map((l) => LANGS[l.name]?.[0]).filter(Boolean))];
  const skillIcons = [...new Set(skills.map((s) => SKILLS[s][1]).filter(Boolean))];

  const headline = [...top.slice(0, 2).map((l) => (l.name === "Blade" ? "Laravel" : l.name)), ...skills.filter((s) => s !== "git").slice(0, 2).map((s) => SKILLS[s][0])];
  const uniq = [...new Set(headline)].slice(0, 3);
  const lines = ["Web Developer", `Building with ${uniq.join(", ").replace(/, ([^,]*)$/, " & $1")}`, "Kathmandu, Nepal"];
  const typing = `https://readme-typing-svg.demolab.com?font=Fira+Code&size=20&pause=1000&color=36BCF7&center=true&vCenter=true&width=600&lines=${lines.map((l) => enc(l).replace(/%20/g, "+")).join(";")}`;

  const longest = Math.max(...top.map((l) => l.name.length));
  const rows = top.map((l) => `${l.name.padEnd(longest)}  ${bar(l.pct)}  ${l.pct.toFixed(1).padStart(5)} %`).join("\n");

  const skillBadges = skills
    .map((s) => { const [label, , c, logo, lc] = SKILLS[s]; return badge(label, c, logo, lc); })
    .join("\n");
  const langBadges = top
    .map((l) => { const m = LANGS[l.name]; return m ? badge(l.name, m[1], m[2], m[3]) : badge(l.name, "555555"); })
    .join("\n");

  return `<p align="center">
<img src="${typing}" alt="${lines.join(" · ")}" />
</p>

<h2>💻 Most Used Languages</h2>

<p align="center">
${icons.length ? `<img src="https://skillicons.dev/icons?i=${icons.join(",")}&perline=10" />` : ""}
</p>

<p align="center">
${langBadges}
</p>

\`\`\`text
${rows}
\`\`\`

<h2>🛠️ Frameworks & Tools</h2>

<p align="center">
${skillIcons.length ? `<img src="https://skillicons.dev/icons?i=${skillIcons.join(",")}&perline=10" />` : ""}
</p>

<p align="center">
${skillBadges}
</p>

<p align="center"><sub>🤖 Auto-detected from ${repoCount} repo${repoCount === 1 ? "" : "s"} · last updated ${date}</sub></p>`;
}

// ---------- main ----------
export async function buildSection(api = { listRepos, gh, detectSkills }) {
  const repos = await api.listRepos();
  const bytes = {};
  const skillCount = {};
  for (const repo of repos) {
    const langs = (await api.gh(`/repos/${repo.full_name}/languages`)) || {};
    for (const [name, n] of Object.entries(langs)) {
      if (IGNORE_LANGS.has(name)) continue;
      bytes[name] = (bytes[name] || 0) + n;
    }
    const skills = await api.detectSkills(repo, langs);
    if (langs.Blade) skills.add("laravel");
    for (const s of skills) skillCount[s] = (skillCount[s] || 0) + 1;
  }

  // Blade is Laravel's template language; fold it into PHP for the language list.
  if (bytes.Blade) { bytes.PHP = (bytes.PHP || 0) + bytes.Blade; delete bytes.Blade; }

  const total = Object.values(bytes).reduce((a, b) => a + b, 0) || 1;
  let top = Object.entries(bytes)
    .map(([name, n]) => ({ name, pct: (n / total) * 100 }))
    .sort((a, b) => b.pct - a.pct)
    .filter((l) => l.pct >= 0.5)
    .slice(0, TOP_N);
  // Re-normalise so the shown languages add up to 100 %.
  const shown = top.reduce((a, l) => a + l.pct, 0) || 1;
  top = top.map((l) => ({ ...l, pct: (l.pct / shown) * 100 }));

  if (repos.length) skillCount.git = skillCount.git || repos.length;
  const skills = Object.entries(skillCount)
    .sort((a, b) => (a[0] === "git") - (b[0] === "git") || b[1] - a[1])
    .map(([s]) => s);

  const date = new Date().toISOString().slice(0, 10);
  return render({ top, skills, repoCount: repos.length, date });
}

async function main() {
  const readme = await readFile(README, "utf8");
  const start = "<!-- SKILLS:START -->";
  const end = "<!-- SKILLS:END -->";
  const i = readme.indexOf(start), j = readme.indexOf(end);
  if (i === -1 || j === -1) throw new Error(`README needs ${start} and ${end} markers`);

  const section = await buildSection();
  const next = `${readme.slice(0, i + start.length)}\n${section}\n${readme.slice(j)}`;

  // Ignore the date line when deciding whether anything really changed.
  const strip = (s) => s.replace(/last updated \d{4}-\d{2}-\d{2}/, "");
  if (strip(next) === strip(readme)) return console.log("No skill changes.");
  await writeFile(README, next);
  console.log("README updated.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
