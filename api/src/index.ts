import { createApp } from './app.ts';
import { consumeMonitoring, dispatchMonitoring } from './monitoring/service.ts';
import { drainRideWeather } from './rides/learning-service.ts';
import {
  consumeStravaMessage,
  dispatchImports,
} from './strava/import-service.ts';
import { cleanStravaFlows } from './strava/routes.ts';
import type { Env } from './types.ts';
import { queue, scheduled } from './worker/wasm.ts';

export { createApp } from './app.ts';

const services = {
  consumeMonitoring,
  dispatchMonitoring,
  drainRideWeather,
  consumeStravaMessage,
  dispatchImports,
  cleanStravaFlows,
};
export default {
  fetch: createApp().fetch,
  scheduled: (controller, env) =>
    scheduled(services, env, controller.scheduledTime),
  queue: (batch, env) => queue(services, env, batch),
} satisfies ExportedHandler<Env>;
