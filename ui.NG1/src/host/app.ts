import { extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import express, { type Express } from 'express';

import { resolveUiPageRoute, isUiEntityPageRoute } from '@manatos/shared-ui';

import {
  NodeUiPageContentSource,
  RepositoryDocumentationSource,
  proxyUiApiRequest,
} from '@manatos/shared-ui/node';

import type { Ng1HostConfig } from './config.js';

import { createNg1AuthRouter } from './auth-router.js';

function requestRelativePath(request: express.Request): string {
  const pathname = new URL(request.url, 'http://manatos.local').pathname;

  return pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment))
    .join('/');
}

function resourceFailureStatus(error: unknown): number {
  if (error instanceof Error && /Invalid|Unsupported/.test(error.message)) {
    return 403;
  }

  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    return 404;
  }

  if (error instanceof Error && /not found/i.test(error.message)) {
    return 404;
  }

  return 500;
}

function looksLikeFileRequest(pathname: string): boolean {
  const last = pathname.split('/').filter(Boolean).at(-1) ?? '';

  return extname(last) !== '';
}

const richTextAssets = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../shared.UI/dist/browser/rich-text',
);

export function createNg1HostApp(config: Ng1HostConfig): Express {
  const app = express();

  const pageSource = new NodeUiPageContentSource();

  const documentationSource = new RepositoryDocumentationSource(config.documentationRepositoryRoot);

  app.disable('x-powered-by');
  app.set('trust proxy', [...(config.trustedProxies ?? [])]);

  app.all(
    ['/api/*path', '/health'],
    express.raw({ type: () => true, limit: '2mb', inflate: false }),
    (request, response) => proxyUiApiRequest(request, response, config.apiBaseUrl),
  );

  app.get('/_manatos/runtime-config.js', (_request, response) => {
    response
      .set('Cache-Control', 'no-store')
      .type('application/javascript')
      .send(
        `globalThis.manatosUiEnvironment = ${JSON.stringify(config.uiEnvironment ?? config.nodeEnv)};`,
      );
  });

  const authRouter = createNg1AuthRouter(config, (oauthRouter) => {
    app.use('/auth/oauth', oauthRouter);
  });
  app.use('/_manatos/auth', authRouter);
  // Native page navigation cannot send a tab selector. Serve the anonymous shell;
  // the browser verifies its tab before mounting a protected surface.
  app.use('/_manatos/rich-text', express.static(richTextAssets));

  app.use('/_manatos/pages', async (request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return next();
    }

    try {
      const resource = await pageSource.readServedResource(requestRelativePath(request));

      if (config.nodeEnv !== 'production') {
        response.set('Cache-Control', 'no-store');
      }

      response.set('Content-Type', resource.contentType).send(Buffer.from(resource.content));
    } catch (error) {
      response.sendStatus(resourceFailureStatus(error));
    }
  });

  app.get('/_manatos/documentation/tree', async (_request, response) => {
    try {
      if (config.nodeEnv !== 'production') {
        response.set('Cache-Control', 'no-store');
      }

      response.json({
        items: await documentationSource.getTree(),
      });
    } catch {
      response.sendStatus(500);
    }
  });

  app.use('/_manatos/documentation/resource', async (request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return next();
    }

    try {
      const resource = await documentationSource.read(requestRelativePath(request));

      if (config.nodeEnv !== 'production') {
        response.set('Cache-Control', 'no-store');
      }

      response.set('x-manatos-documentation-type', resource.resourceType);

      response.set('Content-Type', resource.contentType).send(Buffer.from(resource.content));
    } catch (error) {
      response.sendStatus(resourceFailureStatus(error));
    }
  });

  app.use(
    express.static(config.angularDistRoot, {
      ...(config.nodeEnv !== 'production'
        ? {
            etag: false,
            lastModified: false,
            setHeaders: (response) => response.setHeader('Cache-Control', 'no-store'),
          }
        : {}),
    }),
  );

  const indexFile = resolve(config.angularDistRoot, 'index.html');

  app.use(async (request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return next();
    }

    if (looksLikeFileRequest(request.path)) {
      return next();
    }

    response.set('Cache-Control', 'no-store');
    const route = resolveUiPageRoute(request.path);

    if (!route) {
      response.status(404).sendFile(indexFile);

      return;
    }

    try {
      // Entry/List and Administration are Angular-owned virtual pages, not static HTML.
      if (!isUiEntityPageRoute(route) && route.kind !== 'administration')
        await pageSource.readPage(route.page);

      response.status(200).sendFile(indexFile);
    } catch {
      response.status(500).sendFile(indexFile);
    }
  });

  app.use((_request, response) => response.sendStatus(404));

  return app;
}
