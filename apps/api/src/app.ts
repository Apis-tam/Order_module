import express, { type Express } from 'express';
import { pinoHttp } from 'pino-http';
import type { AppDeps } from './deps';
import { errorHandler, notFoundHandler } from './http/errors';
import { apiRouter, healthRouter } from './routes';

/** Builds the Express app from its dependencies. Holds no state of its own (NFR-7). */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(pinoHttp({ logger: deps.logger }));
  app.use(express.json({ limit: '100kb' }));
  app.use(healthRouter(deps));
  app.use('/api', apiRouter(deps));
  app.use(notFoundHandler);
  app.use(errorHandler(deps.logger));
  return app;
}
