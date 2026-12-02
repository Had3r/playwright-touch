import { writeFileSync } from 'node:fs';
import type { Film, Vitals } from './measure.ts';

/** How a metric stands against the published thresholds. */
export type Rating = 'good' | 'needs improvement' | 'poor';

// The thresholds Google publishes for each metric: up to the first is good, past the second is poor.
const LIMITS = { ttfb: [800, 1800], fcp: [1800, 3000], lcp: [2500, 4000], inp: [200, 500], cls: [0.1, 0.25] } as const;

/** Rates one metric against the published thresholds. A metric the page did not produce has no rating. */
export function rate(metric: keyof typeof LIMITS, value: number | null): Rating | null {
  if (value === null) return null;
  const [good, poor] = LIMITS[metric];
  return value <= good ? 'good' : value <= poor ? 'needs improvement' : 'poor';
}

/** One visit on one device. */
export interface Run {
  /** What it was measured on, for example the phone's model and browser. */
  device: string;
  vitals: Vitals;
  /** Recordings to show as film strips, in order. */
  films?: { label: string; film: Film }[];
}

/** One visit on one device, with what the report should say about it. */
export interface Report extends Run {
  title: string;
  /** The address that was measured. */
  url: string;
  /** How many frames of each recording to show. Default 8. */
  framesPerFilm?: number;
}

/** The same visit on several devices. */
export interface Comparison {
  title: string;
  /** The address that was measured. */
  url: string;
  /** The same visit on several devices, shown side by side in this order. */
  runs: Run[];
  /** How many frames of each recording to show. Default 8. */
  framesPerFilm?: number;
}

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Evenly spaced items, always with the first and the last. */
function pick<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  if (count <= 1) return items.slice(0, Math.max(0, count));
  return Array.from({ length: count }, (_, i) => items[Math.round((i * (items.length - 1)) / (count - 1))]!);
}

const METRICS: { name: string; meaning: string; key: keyof typeof LIMITS; unit: string }[] = [
  {
    name: 'Largest contentful paint',
    meaning: 'When the biggest thing on the first screen was drawn.',
    key: 'lcp',
    unit: 'ms',
  },
  {
    name: 'Interaction to next paint',
    meaning: 'The slowest interaction, from touch to the next picture.',
    key: 'inp',
    unit: 'ms',
  },
  { name: 'Cumulative layout shift', meaning: 'How much the page jumped around on its own.', key: 'cls', unit: '' },
  { name: 'First contentful paint', meaning: 'When the first text or image appeared.', key: 'fcp', unit: 'ms' },
  { name: 'Time to first byte', meaning: 'How long the server took to start answering.', key: 'ttfb', unit: 'ms' },
];

const number = (value: number) => value.toLocaleString('en-GB');

/** One table cell: the value and, under it, how it rates. A value the browser did not report says so. */
function cell(key: keyof typeof LIMITS, value: number | null, unit: string): string {
  if (value === null) return '<td class="value none">not measured</td>';
  const rating = rate(key, value)!;
  return `<td class="value">${number(value)}${unit ? ' ' + unit : ''}<span class="rating ${rating.replace(/ /g, '-')}">${rating}</span></td>`;
}

/** Writes the same visit on several devices as one self-contained HTML file: no network, no other files. */
export function writeComparison(path: string, report: Comparison): void {
  const { runs } = report;
  const head =
    runs.length > 1
      ? `<thead><tr><th></th>${runs.map((run) => `<th scope="col">${escape(run.device)}</th>`).join('')}</tr></thead>`
      : '';
  // No slowest interaction although there were some: each was answered in under 16 ms, which the browser does not list.
  const quick = (run: Run, key: keyof typeof LIMITS) =>
    key === 'inp' && run.vitals.inp === null && run.vitals.interactions > 0;
  const rows = METRICS.map(
    ({ name, meaning, key, unit }) =>
      `<tr><th scope="row">${name}<small>${meaning}</small></th>${runs.map((run) => (quick(run, key) ? '<td class="value">under 16 ms<span class="rating good">good</span></td>' : cell(key, run.vitals[key], unit))).join('')}</tr>`,
  );
  rows.push(
    `<tr><th scope="row">Interactions seen<small>How many touches the page had to answer.</small></th>${runs.map((run) => `<td class="value">${run.vitals.interactions}</td>`).join('')}</tr>`,
    `<tr><th scope="row">Long tasks<small>Stretches over 50 ms in which the page could not react.</small></th>${runs
      .map((run) =>
        run.vitals.longTasks === null
          ? '<td class="value none">not measured</td>'
          : `<td class="value">${run.vitals.longTasks}<span class="note">${number(run.vitals.blocked ?? 0)} ms over the limit</span></td>`,
      )
      .join('')}</tr>`,
  );
  const films = runs.flatMap((run) =>
    (run.films ?? []).map(({ label, film }) => {
      const frames = pick(film.frames, report.framesPerFilm ?? 8);
      const strip = frames
        .map(
          (frame) =>
            `<figure><img alt="" src="data:image/jpeg;base64,${frame.jpeg.toString('base64')}"><figcaption>${(frame.at / 1000).toFixed(2)} s</figcaption></figure>`,
        )
        .join('');
      const where = runs.length > 1 ? `${escape(run.device)}: ` : '';
      return `<section><h2>${where}${escape(label)}</h2><p>${film.frames.length} frames in ${(film.duration / 1000).toFixed(1)} s, ${film.scrolledFor === null ? `the longest pause between two of them ${film.longestPause} ms` : `the page scrolled for ${(film.scrolledFor / 1000).toFixed(1)} s with a longest pause of ${film.longestPause} ms`}. ${frames.length} shown.</p><div class="strip">${strip}</div></section>`;
    }),
  );
  const measuredOn = runs.length > 1 ? `${runs.length} devices` : escape(runs[0]?.device ?? '');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(report.title)}</title>
<style>
  :root { color-scheme: light dark; --ink: #1c1c1c; --soft: #666; --line: #ddd; --paper: #fff; }
  @media (prefers-color-scheme: dark) { :root { --ink: #eee; --soft: #aaa; --line: #3a3a3a; --paper: #161616; } }
  body { margin: 0 auto; max-width: 1040px; padding: 24px 16px 64px; font: 16px/1.5 system-ui, sans-serif; color: var(--ink); background: var(--paper); }
  h1 { font-size: 1.5rem; margin: 0 0 4px; } h2 { font-size: 1.1rem; margin: 40px 0 4px; }
  p { margin: 0 0 12px; color: var(--soft); overflow-wrap: anywhere; }
  .table { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; }
  th, td { text-align: left; padding: 10px 16px 10px 0; border-top: 1px solid var(--line); vertical-align: top; }
  thead th { border-top: 0; font-size: .9rem; color: var(--soft); font-weight: 600; }
  th { font-weight: 600; } th small { display: block; font-weight: 400; color: var(--soft); }
  .value { white-space: nowrap; font-variant-numeric: tabular-nums; } .none { color: var(--soft); }
  .rating, .note { display: block; width: fit-content; margin-top: 4px; font-size: .8rem; }
  .rating { padding: 1px 8px; border-radius: 999px; border: 1px solid currentColor; } .note { color: var(--soft); }
  .good { color: #1a7f37; } .needs-improvement { color: #9a6700; } .poor { color: #cf222e; }
  @media (prefers-color-scheme: dark) { .good { color: #4ac26b; } .needs-improvement { color: #d4a72c; } .poor { color: #ff8182; } }
  .strip { display: flex; gap: 8px; overflow-x: auto; padding-bottom: 8px; }
  figure { margin: 0; flex: 0 0 150px; } img { width: 100%; display: block; border: 1px solid var(--line); border-radius: 6px; }
  figcaption { font-size: .8rem; color: var(--soft); text-align: center; font-variant-numeric: tabular-nums; }
</style>
</head>
<body>
<h1>${escape(report.title)}</h1>
<p>${escape(report.url)}<br>Measured on ${measuredOn}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC.</p>
<div class="table"><table>
${head}
<tbody>
${rows.join('\n')}
</tbody>
</table></div>
${films.join('\n')}
</body>
</html>
`;
  writeFileSync(path, html);
}

/** Writes one visit as one self-contained HTML file. */
export function writeReport(path: string, report: Report): void {
  writeComparison(path, {
    title: report.title,
    url: report.url,
    runs: [{ device: report.device, vitals: report.vitals, films: report.films }],
    framesPerFilm: report.framesPerFilm,
  });
}
