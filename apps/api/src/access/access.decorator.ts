import type { AccessRule } from '@supportflow/contracts';

export const ACCESS_METADATA_KEY = 'supportflow:access';

export function Access(rule: AccessRule): MethodDecorator {
  return (target, propertyKey, descriptor) => {
    const handler: unknown = descriptor.value;
    if (typeof handler !== 'function') {
      const owner = typeof target === 'function' ? target.name : 'target';
      throw new Error(`@Access on ${owner}.${String(propertyKey)} must decorate a method`);
    }
    Reflect.defineMetadata(ACCESS_METADATA_KEY, rule, handler);
  };
}
