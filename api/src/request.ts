import type { z } from 'zod';
import { AppError } from './errors.ts';

export const validateInput = <Schema extends z.ZodType>(
  schema: Schema,
  raw: unknown,
  errorCode = 'BAD_REQUEST',
): z.output<Schema> => {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join('.');
    const message = issue
      ? `${path ? `"${path}" ` : ''}${issue.message}`
      : 'Request body failed validation';
    throw new AppError(400, errorCode, message);
  }
  return result.data;
};
