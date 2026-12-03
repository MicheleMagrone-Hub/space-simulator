import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

/**
 * Development-only helper for photo-review.html (the catalogue of downloaded
 * nebula and galaxy photographs): keeps the reviewer's choices in
 * data-raw/review/decisions.json so they survive the browser and can be read
 * by the build tools. Not part of the published game.
 */
function photoReview() {
  const file = path.resolve('data-raw/review/decisions.json');
  return {
    name: 'photo-review',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__photo-review', (req, res) => {
        if (req.method === 'POST') {
          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
            if (body.length > 1e6) req.destroy();
          });
          req.on('end', () => {
            try {
              const data = JSON.parse(body);
              fs.mkdirSync(path.dirname(file), { recursive: true });
              fs.writeFileSync(file, `${JSON.stringify(data, null, 1)}\n`);
              res.statusCode = 204;
            } catch {
              res.statusCode = 400;
            }
            res.end();
          });
        } else {
          res.setHeader('Content-Type', 'application/json');
          res.end(fs.existsSync(file) ? fs.readFileSync(file) : '{}');
        }
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [photoReview()],
  server: { port: 5173, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
