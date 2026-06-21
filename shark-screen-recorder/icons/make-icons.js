/*
 * make-icons.js — regenerate icon16/32/48/128.png from icon.svg.
 *
 * The icon art lives in icon.svg (an original shark-fin mark on a green->blue
 * gradient rounded square). We rasterize it at 4x with headless Chrome, then
 * downscale to each size with macOS `sips` for crisp results.
 *
 * Run:  node make-icons.js
 * Requires Google Chrome + sips (macOS). On other platforms, render icon.svg
 * to PNG with any SVG rasterizer (e.g. rsvg-convert, Inkscape) instead.
 */
const { execFileSync } = require('child_process');
const path = require('path');

const DIR = __dirname;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SRC = path.join(DIR, 'icon.svg');
const HIRES = '/tmp/shark-icon-hires.png';

execFileSync(CHROME, [
  '--headless', '--disable-gpu',
  '--default-background-color=00000000',
  '--force-device-scale-factor=4',
  '--window-size=128,128',
  `--screenshot=${HIRES}`,
  `file://${SRC}`,
], { stdio: 'ignore' });

[16, 32, 48, 128].forEach((s) => {
  const out = path.join(DIR, `icon${s}.png`);
  execFileSync('sips', ['-z', String(s), String(s), HIRES, '--out', out], { stdio: 'ignore' });
  console.log('wrote', out);
});
