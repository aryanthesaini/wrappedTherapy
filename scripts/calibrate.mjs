/**
 * Simulates a population of listeners, measures each condition's average share — the
 * starting point for BASELINE in src/lib/engine.ts — then fits BASELINE so every condition wins about
 * equally often, and prints the before/after distribution.
 *
 *   npm run calibrate            # prints a freshly fitted BASELINE + the distribution
 *   npm run calibrate -- 5000    # bigger sample
 */
import { createServer } from 'vite';

const N = Number(process.argv[2]) || 3000;
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const load = (p) => server.ssrLoadModule(p);
const [{ ARTISTS }, { SONGS }, engine, { CONDITION_IDS }] = await Promise.all([
  load('/src/data/artists.ts'),
  load('/src/data/songs.ts'),
  load('/src/lib/engine.ts'),
  load('/src/data/conditions.ts'),
]);
const { scoreWrapped, shares, balance, seededRandom, BASELINE, SCORED } = engine;

// Seeded so runs are reproducible.
let seed = 1;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const popular = (a) => a[Math.floor(a.length * rnd() ** 1.8)]; // skew toward the head of the list

// The hand-curated rows at the top of artists.ts are the big names; the catalogue is the long tail.
const CURATED = 354;
const desi = (a) => a.region === 'IN' || a.region === 'PK';
const pools = {
  headD: ARTISTS.slice(0, CURATED).filter(desi),
  headG: ARTISTS.slice(0, CURATED).filter((a) => !desi(a)),
  tailD: ARTISTS.filter(desi),
  tailG: ARTISTS.filter((a) => !desi(a)),
};
const songsBy = new Map();
for (const s of SONGS) songsBy.set(s.artists[0], [...(songsBy.get(s.artists[0]) ?? []), s]);

function listener() {
  const desiShare = pick([0.95, 0.8, 0.6, 0.3, 0.1]);
  const draw = () => {
    const d = rnd() < desiShare;
    return rnd() < 0.75 ? popular(d ? pools.headD : pools.headG) : pick(d ? pools.tailD : pools.tailG);
  };
  const artists = new Set();
  while (artists.size < 5) artists.add(draw().name);
  const topArtists = [...artists];
  const topSongs = [];
  for (let i = 0; i < 5; i++) {
    const pool = songsBy.get(rnd() < 0.6 ? topArtists[i] : draw().name);
    if (pool) {
      const s = pick(pool);
      topSongs.push({ title: s.title, artist: s.artists[0], artists: s.artists });
    }
  }
  const minutesListened = rnd() < 0.4 ? 20000 + rnd() * 90000 : undefined;
  return { platform: 'spotify', year: 2025, topArtists, topSongs, minutesListened };
}

// Taste clusters we've seen dominate one result; reported separately so no cohort collapses onto one card.
const COHORTS = {
  'Bollywood mainstream': ['Arijit Singh', 'Pritam', 'Atif Aslam', 'Jubin Nautiyal', 'Shreya Ghoshal', 'Sonu Nigam', 'KK', 'Vishal Mishra', 'Darshan Raval', 'Sachet Tandon', 'B Praak', 'Armaan Malik', 'Badshah', 'Yo Yo Honey Singh', 'A. R. Rahman', 'Anuv Jain', 'Aditya Rikhari', 'Talwiinder', 'Karan Aujla', 'AP Dhillon', 'Diljit Dosanjh', 'Shubh', 'Taylor Swift', 'The Weeknd', 'Ed Sheeran', 'Prateek Kuhad', 'Mitraz', 'Faheem Abdullah', 'Hasan Raheem', 'Kishore Kumar', 'Anirudh Ravichander', 'Sid Sriram', 'Mohit Chauhan'],
  'Punjabi / hip-hop': ['Karan Aujla', 'AP Dhillon', 'Talwiinder', 'Shubh', 'Diljit Dosanjh', 'Sidhu Moose Wala', 'Seedhe Maut', 'Hanumankind', 'DIVINE', 'KR$NA', 'MC Stan', 'Raftaar', 'Travis Scott', 'Drake', 'Kanye West', 'The Weeknd', 'Kendrick Lamar', 'Arijit Singh', 'Anuv Jain', 'Hasan Raheem', 'Badshah', 'Yo Yo Honey Singh', 'Bohemia', 'King', 'Playboi Carti', 'Metro Boomin', 'Future', '21 Savage', 'Pritam', 'Aditya Rikhari'],
  'Global pop': ['Taylor Swift', 'Sabrina Carpenter', 'Olivia Rodrigo', 'Billie Eilish', 'Lana Del Rey', 'Ariana Grande', 'Dua Lipa', 'Harry Styles', 'Ed Sheeran', 'The Weeknd', 'Gracie Abrams', 'Chappell Roan', 'Conan Gray', 'SZA', 'Arctic Monkeys', 'Coldplay', 'Arijit Singh', 'Lorde', 'Benson Boone', 'Justin Bieber'],
};
const fromCohort = (pool) => {
  const s = new Set();
  while (s.size < 5) s.add(pool[Math.floor(pool.length * rnd() ** 1.5)]);
  const topArtists = [...s];
  const topSongs = topArtists.flatMap((a) => {
    const p = songsBy.get(a);
    if (!p) return [];
    const x = pick(p);
    return [{ title: x.title, artist: x.artists[0], artists: x.artists }];
  });
  return { platform: 'spotify', year: 2025, topArtists, topSongs };
};

// General population, plus extra weight on the cohorts above (they're most of the real audience).
const people = [
  ...Array.from({ length: N }, listener),
  ...Object.values(COHORTS).flatMap((pool) => Array.from({ length: Math.round(N / 6) }, () => fromCohort(pool))),
];
const cohortPeople = Object.fromEntries(Object.entries(COHORTS).map(([k, pool]) => [k, Array.from({ length: 1000 }, () => fromCohort(pool))]));
const raws = people.map((p) => shares(scoreWrapped(p).scores));

// Replays the exact per-person nudge each round so the fit sees what diagnose() will produce.
function tally(group = people, groupRaws = raws) {
  const n = Object.fromEntries(CONDITION_IDS.map((c) => [c, 0]));
  const conf = [];
  groupRaws.forEach((raw, i) => {
    const pct = balance(raw, seededRandom(group[i]));
    const primary = CONDITION_IDS.reduce((a, c) => (pct[c] > pct[a] ? c : a));
    n[primary]++;
    conf.push(pct[primary]);
  });
  conf.sort((a, b) => a - b);
  return { n, conf };
}

const before = tally();

// Start from each condition's mean share, then nudge divisors until win rates are ~equal.
for (const c of SCORED) BASELINE[c] = raws.reduce((a, r) => a + r[c], 0) / raws.length;
const target = people.length / SCORED.length;
let after;
for (let round = 0; round < 60; round++) {
  after = tally();
  for (const c of SCORED) BASELINE[c] *= ((after.n[c] + 1) / target) ** 0.35;
  const sum = SCORED.reduce((a, c) => a + BASELINE[c], 0);
  for (const c of SCORED) BASELINE[c] /= sum;
}
after = tally();

const pct = (k, of = people.length) => `${((100 * k) / of).toFixed(1)}%`.padStart(6);
console.log(`${people.length} simulated listeners\n\ncondition        divisor   primary (current → recalibrated)`);
for (const c of [...SCORED].sort((a, b) => after.n[b] - after.n[a])) {
  console.log(`${c.padEnd(16)} ${BASELINE[c].toFixed(3).padStart(7)}    ${pct(before.n[c])} → ${pct(after.n[c])}`);
}
console.log('\nBy taste cluster (top 4 results, recalibrated):');
for (const [k, group] of Object.entries(cohortPeople)) {
  const { n } = tally(group, group.map((p) => shares(scoreWrapped(p).scores)));
  const top = [...SCORED].sort((a, b) => n[b] - n[a]).slice(0, 4);
  console.log(`  ${k.padEnd(22)} ${top.map((c) => `${c} ${pct(n[c], group.length).trim()}`).join(', ')}`);
}
const q = (a, f) => a[Math.floor(a.length * f)].toFixed(2);
console.log(`\nconfidence p10/p50/p90 (recalibrated): ${q(after.conf, 0.1)} / ${q(after.conf, 0.5)} / ${q(after.conf, 0.9)}`);
console.log('\nPaste into src/lib/engine.ts:\n\n// prettier-ignore\nexport const BASELINE: Scores = {');
const r = (c) => `${c}: ${BASELINE[c].toFixed(3)}`;
console.log(`  ${SCORED.slice(0, 6).map(r).join(', ')},\n  ${SCORED.slice(6).map(r).join(', ')}, niche: 1,\n};`);

await server.close();
