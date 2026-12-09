import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { db as defaultDb } from './db.js';
import { createVideosRouter } from './routes/videos.js';
import { createLookupRouter } from './routes/lookup.js';
import { createVocabRouter } from './routes/vocab.js';
import { createProgressRouter } from './routes/progress.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '../.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

export function createApp(database: DatabaseSync = defaultDb) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/videos', createVideosRouter(database));
  app.use('/api/lookup', createLookupRouter(database));
  app.use('/api/vocab', createVocabRouter(database));
  app.use('/api/progress', createProgressRouter(database));

  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const PORT = Number(process.env.PORT || 3001);
  const app = createApp();
  app.listen(PORT, () => {
    console.log(`EchoLine API listening on http://localhost:${PORT}`);
  });
}
