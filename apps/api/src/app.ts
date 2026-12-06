import express, { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { ZodError } from 'zod';
import { config } from './config';
import { authenticate } from './auth';
import { pgErrorResponse } from './errors';
import { HttpError } from './util';
import { publicAuthRoutes, sessionRoutes } from './routes/auth';
import { demoRoutes } from './routes/demo';
import { staffRoutes } from './routes/staff';
import { settingsRoutes } from './routes/settings';
import { pupilRoutes } from './routes/pupils';
import { feeRoutes, homeRoutes } from './routes/fees';
import { teachingRoutes } from './routes/teaching';
import { attendanceRoutes } from './routes/attendance';
import { marksRoutes } from './routes/marks';
import { gradingRoutes } from './routes/grading';
import { reportRoutes } from './routes/reports';
import { promotionRoutes } from './routes/promotion';
import { messageRoutes } from './routes/messages';
import { expenseRoutes } from './routes/expenses';
import { importRoutes } from './routes/import';
import { exportRoutes } from './routes/exports';
import { dashboardRoutes } from './routes/dashboard';

export function createApp(opts: { rateLimit?: boolean } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(helmet());
  app.get('/api/health', (_req, res) => { res.json({ ok: true }); });
  // every route parses at 100 kb, except the statement import: it takes a CSV of up to 2 MB inside the JSON body,
  // and gets its bigger limit only after authenticate has passed (see api.use('/import', ...) below), so an
  // anonymous request can never make the server parse 2.5 MB
  const json100kb = express.json({ limit: '100kb' });
  app.use((req, res, next) => {
    const p = req.path.toLowerCase();
    return p === '/api/import' || p.startsWith('/api/import/') ? next() : json100kb(req, res, next);
  });
  app.use(cookieParser());

  const api = express.Router();
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  // CSRF hardening: writes must be same-origin JSON
  api.use((req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const site = req.get('sec-fetch-site');
    if (site && site !== 'same-origin' && site !== 'none') return next(new HttpError(403, 'Cross-site request blocked'));
    if (!req.is('application/json')) return next(new HttpError(415, 'Content-Type must be application/json'));
    next();
  });

  api.use(publicAuthRoutes(opts));
  api.use(demoRoutes(opts));
  api.use((req, res, next) => (req.path === '/auth/login' || req.path === '/auth/logout' || req.path.startsWith('/demo/') ? next() : authenticate(req, res, next)));
  api.use('/import', express.json({ limit: '2.5mb' }));
  api.use(sessionRoutes());
  api.use(settingsRoutes());
  api.use(staffRoutes());
  api.use(pupilRoutes());
  api.use(feeRoutes());
  api.use(homeRoutes());
  api.use(teachingRoutes());
  api.use(attendanceRoutes());
  api.use(marksRoutes());
  api.use(gradingRoutes());
  api.use(reportRoutes());
  api.use(promotionRoutes());
  api.use(messageRoutes());
  api.use(expenseRoutes());
  api.use(importRoutes());
  api.use(exportRoutes());
  api.use(dashboardRoutes());
  api.use((_req, _res, next) => next(new HttpError(404, 'Not found')));
  app.use('/api', api);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) return res.status(400).json({ error: err.issues.map((i) => i.message).join('; '), issues: err.issues });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if ((err as any)?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if ((err as any)?.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large' });
    const mapped = pgErrorResponse(err);
    if (mapped) return res.status(mapped.status).json({ error: mapped.error });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  });
  return app;
}
