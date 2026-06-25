import { readFileSync, writeFileSync, mkdirSync } from 'fs';

const raw = readFileSync('content.js', 'utf8');
const lines = raw.split('\n');
const bodyLines = lines.slice(11, lines.length - 2);

const sections = [
  { file: 'constants-state.js', start: 0, end: 153 },
  { file: 'dom-scrape.js', start: 154, end: 556 },
  { file: 'prices-collection.js', start: 557, end: 1003 },
  { file: 'grid-filters.js', start: 1004, end: 1337 },
  { file: 'grid-layout.js', start: 1338, end: 1961 },
  { file: 'cart-ui.js', start: 1962, end: 2300 },
  { file: 'grid-main.js', start: 2301, end: 2442 },
  { file: 'badges.js', start: 2443, end: 2579 },
  { file: 'observer.js', start: 2580, end: bodyLines.length - 1 }
];

mkdirSync('src/content/modules', { recursive: true });

for (const { file, start, end } of sections) {
  const chunk = bodyLines.slice(start, end + 1).join('\n');
  writeFileSync(
    `src/content/modules/${file}`,
    `// --- ${file} ---\n${chunk}\n`
  );
}

console.log('Wrote', sections.length, 'content modules from content.js');
