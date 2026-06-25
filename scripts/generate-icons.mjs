import sharp from 'sharp';
import { mkdirSync } from 'fs';

mkdirSync('icons', { recursive: true });

const sizes = [16, 48, 128];

for (const size of sizes) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect width="${size}" height="${size}" rx="${Math.max(2, size / 8)}" fill="#4f46e5"/>
    <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#fff" font-family="Segoe UI,Arial,sans-serif" font-size="${size * 0.38}" font-weight="700">MM</text>
  </svg>`;

  await sharp(Buffer.from(svg)).png().toFile(`icons/icon${size}.png`);
  console.log('Wrote icons/icon' + size + '.png');
}
