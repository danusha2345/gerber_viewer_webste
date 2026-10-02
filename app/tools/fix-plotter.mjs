// Исправление известной опечатки @sctg/gerber-plotter: deltaX радиусной дуги.
// Один общий плоттер используется SVG и Worker, поэтому правка нужна обоим.
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const file = require.resolve('@sctg/gerber-plotter/lib/_operate.js');
const source = await readFile(file, 'utf8');
const incorrect = '  var deltaX = end[0] - start[1]\n';
const corrected = '  var deltaX = end[0] - start[0]\n';
if (!source.includes(incorrect)) {
  if (!source.includes(corrected)) throw new Error('Изменился arcCenterFromRadius: проверьте исправление плоттера');
} else {
  if (source.split(incorrect).length !== 2 || !source.includes('var arcCenterFromRadius = function')) {
    throw new Error('Неоднозначное исправление arcCenterFromRadius');
  }
  await writeFile(file, source.replace(incorrect, corrected));
  console.log('Исправлена deltaX радиусной дуги в @sctg/gerber-plotter');
}
