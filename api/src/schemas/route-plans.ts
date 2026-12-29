import { z } from '@hono/zod-openapi';
import { ridingWindowSchema } from '../recommendations/planning.ts';

export const routePlanInputSchema = z.strictObject({
  // Calendar validation uses the rider's local seven-day range (422).
  date: z.string().openapi({ format: 'date' }),
  window: z.union([ridingWindowSchema, z.null()]),
});
export const routePlanSchema = routePlanInputSchema
  .extend({
    routeId: z.uuid(),
    date: z.iso.date(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('RoutePlan');
export type RoutePlan = z.infer<typeof routePlanSchema>;
