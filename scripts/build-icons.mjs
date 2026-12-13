// Render the extension icons from the SVG masters in icons/ into the PNG
// sizes the manifest asks for. Run with `npm run icons`.
//
// The two smallest sizes come from icon-small.svg, which has a larger
// hourglass with thicker plates: at 16 px the regular one loses its shape.
//
// Chrome caches an unpacked extension's icons by file path and keeps showing
// the old picture after a reload. If you redesign the icon, change the file name here
// and in public/manifest.json (and the notification icon in the service
// worker) so the new files get new paths.
import { readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const root = new URL('..', import.meta.url);
const master = readFileSync(new URL('icons/icon.svg', root));
const small = readFileSync(new URL('icons/icon-small.svg', root));

for (const size of [16, 32, 48, 128]) {
  const svg = size <= 32 ? small : master;
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(new URL(`public/icons/hourglass-${size}.png`, root), png);
  console.log(`hourglass-${size}.png  ${png.length} bytes`);
}
