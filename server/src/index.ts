import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db as defaultDb, type DbClient } from './db.js';
import { attachUser, isAuthEnabled } from './middleware/auth.js';
import { createVideosRouter } from './routes/videos.js';
import { createLookupRouter } from './routes/lookup.js';
import { createVocabRouter } from './routes/vocab.js';
import { createProgressRouter } from './routes/progress.js';

const __dirname = import.meta.url ? path.dirname(fileURLToPath(import.meta.url)) : process.cwd();
const envPath = path.resolve(__dirname, '../.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

export function createApp(database: DbClient = defaultDb) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', async (_req, res) => {
    try {
      await database.init();
      res.json({ ok: true, db: database.kind, auth: isAuthEnabled() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'DB error' });
    }
  });

  app.use('/api', attachUser);
  app.use('/api/videos', createVideosRouter(database));
  app.use('/api/lookup', createLookupRouter(database));
  app.use('/api/vocab', createVocabRouter(database));
  app.use('/api/progress', createProgressRouter(database));

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Lỗi máy chủ nội bộ.' });
  });

  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (!process.env.VERCEL && fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return app;
}

const app = createApp();
export default app;

const isMain =
  !process.env.VERCEL &&
  Boolean(import.meta.url) &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const PORT = Number(process.env.PORT || 3001);
  app.listen(PORT, () => {
    console.log(`EchoLine API listening on http://localhost:${PORT} (${defaultDb.kind})`);
  });
}
