import { productionApiUrl } from '@ride-on/core/api';
import { defineConfig } from 'wxt';

// Tests build against a local mock API; real builds use production.
const apiUrl = process.env.WXT_API_URL ?? productionApiUrl;

export default defineConfig({
  imports: false,
  zip: { artifactTemplate: '{{name}}-{{version}}-{{browser}}.zip' },
  vite: () => ({
    define: { __API_URL__: JSON.stringify(apiUrl) },
    oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  }),
  manifest: ({ browser }) => ({
    name: 'Ride On',
    minimum_chrome_version: browser === 'safari' ? undefined : '121',
    description:
      'Pick the best of your saved cycle.travel routes, and the best time to ride it.',
    // CI stamps release builds; otherwise WXT uses package.json's version.
    version: process.env.EXTENSION_VERSION,
    // Fixed public key → stable ID gafikjcoeoddjgojefhmdpjkjpbhmjle, so the OAuth
    // redirect https://<id>.chromiumapp.org/ride-on stays registered for unpacked installs.
    // The Web Store rejects `key`, so STORE_BUILD drops it and the store assigns its own ID.
    // Safari has neither: its sign-in uses a tab that lands on the API.
    key:
      process.env.STORE_BUILD || browser === 'safari'
        ? undefined
        : 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA2X7uyn3ju7ym9BcGtb6S63MFM3DmWHcZp7k80dk1/g2X0ehL3mo51+Tg+CshNrQxcuA0pUo/NFmPGEvTtNLNjZxBdc57F/qD3WuWa+4NGSXWu03JXnhC6pt6QTq643rRlg+FLNX5GFjs2NyDQs6QKTdOWHPoZiIARiKHasaU88bObdMmeVUwfLhWQaETdhYQYdR2LhDJWIjf2qV/z+LV1Jq4e4eSQlXsgR2jvY8f4UPdRB2RDmroGp8LyEcGbwjldRdxuwNk7+GCgCAfWv2/ys9JXew0NYGniI3Uh6WFlp+QjDZC7c2eHqMnVtH75EXpw2toozKzDu3qaP9t2Lup/wIDAQAB',
    permissions: [
      ...(browser === 'safari' ? ['nativeMessaging'] : ['identity']),
      'storage',
      // Safari counts its storage database's size on disk, which grows with every state write,
      // and refuses writes past ~5 MB long before the state itself (~120 KB) gets near it.
      'unlimitedStorage',
      // Re-injects the Journeys script into pages left on an old copy by an update.
      'scripting',
      // Turns Ride On back on at the end of a pause, with no panel open.
      'alarms',
      // Chrome: Track on the Journeys page turns notifications on, and a page can't ask.
      // Safari's app owns them.
      ...(browser === 'safari' ? [] : ['notifications']),
    ],
    // For scripting; Safari asks per site, so this also lists cycle.travel for the popup's request.
    host_permissions: [`${apiUrl}/*`, 'https://cycle.travel/*'],
    action: { default_title: 'Ride On' },
    web_accessible_resources: [
      {
        resources: ['fonts/*', 'ride-on-icon.png'],
        matches: ['https://cycle.travel/*'],
      },
    ],
  }),
});
