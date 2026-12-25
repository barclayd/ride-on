import { run } from 'remix/component';
import { report } from './report.ts';

// Another origin's script and the browser's own notices come without an error, so they're left out.
window.addEventListener('error', ({ error }) => error && report(error));
window.addEventListener('unhandledrejection', ({ reason }) => report(reason));

// Hydrates every client entry on the page (only the map so far). Entries are served as built files
// under /assets, so a plain import resolves them.
const app = run({
  async loadModule(url, name) {
    return (await import(url))[name];
  },
});
app.addEventListener('error', ({ error }) => {
  console.error('Component error:', error);
  report(error);
});
await app.ready();
