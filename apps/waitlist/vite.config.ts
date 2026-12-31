import type { IncomingMessage, ServerResponse } from 'node:http';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

import { createWaitlistApp } from './src/api/app.js';
import { MemoryWaitlistRepository } from './src/api/db/memory-repo.js';
import { DevEmailProvider } from './src/api/email/dev.js';
import { MemoryRateLimiter } from './src/api/rate-limit.js';

function waitlistDevApiPlugin(): Plugin {
  const repo = new MemoryWaitlistRepository();
  const emailProvider = new DevEmailProvider(true);
  const rateLimiter = new MemoryRateLimiter();

  return {
    name: 'prisms-waitlist-dev-api',
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const reqUrl = req.url ?? '/';
        if (!reqUrl.startsWith('/api/')) {
          next();
          return;
        }

        const host = req.headers.host ?? 'localhost:5175';
        const protocol = 'http';
        const fullUrl = new URL(reqUrl, `${protocol}://${host}`);
        const origin = `${protocol}://${host}`;

        const app = createWaitlistApp({
          repo,
          emailProvider,
          rateLimiter,
          publicSiteUrl: process.env.PUBLIC_SITE_URL || origin,
          foundingCap: Number.parseInt(process.env.FOUNDING_CAP ?? '500', 10) || 500,
          referralGoal: Number.parseInt(process.env.REFERRAL_GOAL ?? '3', 10) || 3,
          devMode: true,
        });

        try {
          const method = req.method ?? 'GET';
          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) headers.append(key, item);
            } else if (typeof value === 'string') {
              headers.set(key, value);
            }
          }

          let body: Uint8Array | undefined;
          if (method !== 'GET' && method !== 'HEAD') {
            const chunks: Buffer[] = [];
            for await (const chunk of req) {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
            body = Buffer.concat(chunks);
          }

          const fetchRequest = new Request(fullUrl.toString(), {
            method,
            headers,
            body: body ? (body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer) : undefined,
          });

          const response = await app.fetch(fetchRequest);
          res.statusCode = response.status;
          response.headers.forEach((value, key) => {
            res.setHeader(key, value);
          });
          const arrayBuffer = await response.arrayBuffer();
          res.end(Buffer.from(arrayBuffer));
        } catch (err) {
          console.error('[waitlist:dev-api] Error handling request:', err);
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'Internal server error.' }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), waitlistDevApiPlugin()],
  server: {
    port: 5175,
  },
});
