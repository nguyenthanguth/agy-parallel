// Compile the Windows helper into dist/native/agyp-ac.exe. Runs after tsc in `npm run build`; does nothing off Windows.
import { compileHelper } from '../dist/windows/helper.js';

if (process.platform === 'win32') {
  console.log(`built ${await compileHelper()}`);
}
