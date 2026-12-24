import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const name = `ride-on-score-bench-${randomBytes(5).toString('hex')}`;
const config = {
  name,
  main: 'worker.js',
  compatibility_date: '2026-10-09',
  workers_dev: true,
  preview_urls: false,
  limits: { cpu_ms: 5000 },
  containers: [
    {
      class_name: 'Bench',
      image: './Dockerfile',
      instance_type: 'standard-4',
      max_instances: 1,
    },
  ],
  durable_objects: { bindings: [{ name: 'BENCH', class_name: 'Bench' }] },
  migrations: [{ tag: 'v1', new_sqlite_classes: ['Bench'] }],
};
writeFileSync('target/deploy/wrangler.json', JSON.stringify(config, null, 2), {
  flag: 'wx',
});
writeFileSync(
  'target/token.json',
  JSON.stringify({ TOKEN: randomBytes(32).toString('hex') }),
  { flag: 'wx', mode: 0o600 },
);
console.log(name);
