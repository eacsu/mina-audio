import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.json'], {
  stdio: 'inherit',
});
copyFileSync('src/styles.css', 'dist/styles.css');
copyFileSync('src/pcm-worklet.js','dist/pcm-worklet.js');
execFileSync(process.execPath, [require.resolve('assemblyscript/bin/asc.js'),
  'assembly/spectrum.ts','--enable','simd','--runtime','stub','--optimize',
  '--noAssert','--outFile','dist/spectrum.wasm'], {stdio:'inherit'});
