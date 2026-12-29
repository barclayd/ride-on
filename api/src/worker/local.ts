import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export default readFileSync(
  fileURLToPath(
    new URL('../../rust/target/worker/ride_bg.wasm', import.meta.url).href,
  ),
);
