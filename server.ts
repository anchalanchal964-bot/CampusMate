import express from 'express';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import apiRouter from './server/routes/api.js';
import { initNotificationScheduler } from './server/services/notificationService.js';
import { initializeSamplePDFs } from './server/services/pdfService.js';

dotenv.config();

// Prevent unexpected process exits on background tasks
process.on('unhandledRejection', (reason) => {
  console.error('[Warning] Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Error] Uncaught Exception:', err);
});

// Runtime environment health check - log warnings rather than crashing if variables are missing
function checkEnvironment() {
  const optionalVars = ['MONGODB_URI', 'JWT_SECRET', 'OPENAI_API_KEY', 'GEMINI_API_KEY'];
  const missing: string[] = [];

  for (const v of optionalVars) {
    if (!process.env[v] || process.env[v]?.trim() === '') {
      missing.push(v);
    }
  }

  if (missing.length > 0) {
    console.info(`[Info] Optional environment variables not provided: ${missing.join(', ')}. The application will use its built-in in-memory state and fallback providers.`);
  }

  if (!process.env.GEMINI_API_KEY) {
    console.warn('[Warning] GEMINI_API_KEY is not set. Academic assistant will use local portal data fallback.');
  }
}

async function startServer() {
  checkEnvironment();
  const app = express();

  // Detect production vs dev mode
  const isProduction = process.env.NODE_ENV === 'production' || (typeof __filename !== 'undefined' && __filename.endsWith('.cjs'));

  // In production (Cloud Run), listen on process.env.PORT (typically 8080) for Cloud Run health checks & ingress routing.
  // In development, the AI Studio dev container uses port 3000 behind its nginx proxy.
  const port = (isProduction && process.env.PORT) ? parseInt(process.env.PORT, 10) : 3000;

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // Comprehensive health check endpoints for Cloud Run, Kubernetes, and load balancers
  app.get(['/health', '/healthz', '/api/health'], (req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'CampusMate Student Assistant Portal API',
      timestamp: new Date().toISOString()
    });
  });

  // Serve static public assets (including event photos)
  const publicDir = path.join(process.cwd(), 'public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
  }

  // Mount modular REST APIs
  app.use('/api', apiRouter);

  // Start background notification engine
  initNotificationScheduler();

  // Initialize sample PDF deliverables for student submissions
  initializeSamplePDFs();

  // Vite middleware for development & static fallback for production
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Robust resolution of dist directory
    const candidates = [
      path.join(process.cwd(), 'dist'),
      typeof __dirname !== 'undefined' ? __dirname : '',
      typeof __dirname !== 'undefined' ? path.resolve(__dirname, '..', 'dist') : '',
    ].filter(Boolean);

    const distPath = candidates.find(p => fs.existsSync(path.join(p, 'index.html'))) || candidates[0];

    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Bind primary server
  app.listen(port, '0.0.0.0', () => {
    console.log(`CampusMate Server running at http://0.0.0.0:${port}`);
  });

  // In production, if Cloud Run assigned a port other than 3000, also attempt to listen on 3000
  // as a secondary listener in case internal proxies or local tests route to 3000.
  if (isProduction && port !== 3000) {
    try {
      const secondaryServer = app.listen(3000, '0.0.0.0', () => {
        console.log(`CampusMate secondary listener active on http://0.0.0.0:3000`);
      });
      secondaryServer.on('error', () => {
        // Silently ignore if port 3000 is occupied or not allowed
      });
    } catch {
      // Silently ignore
    }
  }
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
});
