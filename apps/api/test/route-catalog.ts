import type { INestApplication } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { ACCESS_METADATA_KEY } from '../src/access/access.decorator.js';

export interface DiscoveredRoute {
  key: string;
  method: string;
  path: string;
  controller: string;
  handlerName: string;
  handler: object;
  declaredRule: unknown;
}

function methodName(value: unknown): string | undefined {
  switch (value) {
    case RequestMethod.GET:
      return 'GET';
    case RequestMethod.POST:
      return 'POST';
    case RequestMethod.PUT:
      return 'PUT';
    case RequestMethod.DELETE:
      return 'DELETE';
    case RequestMethod.PATCH:
      return 'PATCH';
    case RequestMethod.OPTIONS:
      return 'OPTIONS';
    case RequestMethod.HEAD:
      return 'HEAD';
    default:
      return undefined;
  }
}

function routePath(controllerPath: unknown, methodPath: unknown): string {
  const controller = typeof controllerPath === 'string' ? controllerPath : '';
  const method = typeof methodPath === 'string' ? methodPath : '';
  const joined = [controller, method]
    .filter((part) => part.length > 0 && part !== '/')
    .join('/')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '');
  return joined.length === 0 ? '/' : `/${joined}`;
}

export function discoverRoutes(app: INestApplication): DiscoveredRoute[] {
  const discovery = app.get(DiscoveryService);
  const scanner = app.get(MetadataScanner);
  const routes: DiscoveredRoute[] = [];
  for (const wrapper of discovery.getControllers()) {
    const metatype: unknown = wrapper.metatype;
    const instance: unknown = wrapper.instance;
    if (typeof metatype !== 'function' || typeof instance !== 'object' || instance === null) {
      continue;
    }
    const controllerPath: unknown = Reflect.getMetadata(PATH_METADATA, metatype);
    const prototype: unknown = Object.getPrototypeOf(instance);
    if (typeof prototype !== 'object' || prototype === null) {
      continue;
    }
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler: unknown = Object.getOwnPropertyDescriptor(prototype, name)?.value;
      if (typeof handler !== 'function') {
        continue;
      }
      const method = methodName(Reflect.getMetadata(METHOD_METADATA, handler));
      if (method === undefined) {
        continue;
      }
      const path = routePath(controllerPath, Reflect.getMetadata(PATH_METADATA, handler));
      routes.push({
        key: `${method} ${path}`,
        method,
        path,
        controller: metatype.name,
        handlerName: name,
        handler,
        declaredRule: Reflect.getMetadata(ACCESS_METADATA_KEY, handler),
      });
    }
  }
  return routes.sort((a, b) => a.key.localeCompare(b.key));
}
