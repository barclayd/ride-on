import { get, post, route } from 'remix/routes';

export const routes = route({
  home: get('/'),
  route: get('/routes/:routeId'),
  // The same page as home: the preferences and Edit Library push inside its panel (SPEC §4).
  preferences: get('/preferences'),
  preferencesSection: get('/preferences/:section'),
  library: get('/library'),
  signIn: get('/sign-in'),
  startSignIn: post('/sign-in'),
  callback: get('/auth/callback'),
  signOut: post('/sign-out'),
  // SPEC §12.4. More specific than the proxy below, so it wins.
  libraryGeometry: get('/api/library-geometry'),
  // SPEC §11.3.
  clientErrors: post('/api/client-errors'),
  // The BFF proxy (SPEC §11.2): any method.
  api: '/api/*path',
});
