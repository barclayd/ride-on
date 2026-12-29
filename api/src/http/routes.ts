import { OpenAPIHono } from '@hono/zod-openapi';
import type { Bindings } from '../types.ts';

// Used only for contract generation. Rust owns request dispatch.
export const createRouter = () => {
  const app = new OpenAPIHono<Bindings>();
  app.openAPIRegistry.registerComponent('securitySchemes', 'session', {
    type: 'http',
    scheme: 'bearer',
    description: 'Ride On session token from the browser PKCE handoff.',
  });
  return app;
};
