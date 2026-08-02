import { vValidator } from '@hono/valibot-validator';
import type { GenericSchema } from 'valibot';
import { errorBody } from '../http';

type Target = 'json' | 'query' | 'param';

/**
 * `vValidator` with our error envelope, so a validation failure reads the same
 * as every other failure the app has to render.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors vValidator's own signature
export function validate<S extends GenericSchema<any, any>>(target: Target, schema: S) {
  return vValidator(target, schema, (result, c) => {
    if (!result.success) {
      const first = result.issues[0];
      const path = first.path?.map((segment) => String(segment.key)).join('.');
      const where = path ? `${path}: ` : '';
      return c.json(errorBody('invalid_request', `${where}${first.message}`), 400);
    }
    return undefined;
  });
}
