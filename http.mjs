import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
const routes = [];

const assets = new Map();
for (const name of ['index.html', 'style.css', 'app.js', 'model.js', 'notifications.js', 'dashboard.js', 'drawing.js', 'export.js', 'pdf-lib.js', 'pdf-lib.LICENSE.txt']) {
    const data = readFileSync(new URL('./public/' + name, import.meta.url));
    const type = name.endsWith('.txt') ? 'text/plain' : name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
    const etag = 'W/"' + createHash('sha256').update(data).digest('hex') + '"';
    assets.set(name === 'index.html' ? '/' : '/' + name, { data, gzip: gzipSync(data), type, etag });
}

export function acceptsGzip(req) {
    return (req.headers['accept-encoding'] || '').split(',').some(value => {
        const [coding, quality] = value.trim().toLowerCase().split(/\s*;\s*q=/);
        return coding === 'gzip' && (quality === undefined || Number(quality) > 0);
    });
}

export function router(prefix = '') {
    const api = {};
    for (const method of ['get', 'post', 'patch', 'all'])
        api[method] = (paths, handler) => {
            for (const path of [paths].flat())
                routes.push({ method, path: new RegExp('^' + (prefix + path).replace(/:(\w+)/g, '(?<$1>[^/]+)') + '/?$'), handler });
        };
    return api;
}

export function listen(port, authorize) {
    const server = createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Frame-Options', 'DENY');
        res.sendStatus = code => { res.writeHead(code); res.end(); };
        res.json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
        try {
            req.path = new URL(req.url, 'http://localhost').pathname;
            const asset = assets.get(req.path);
            if (asset) {
                res.setHeader('Cache-Control', 'public, no-cache');
                res.setHeader('ETag', asset.etag);
                res.setHeader('Vary', 'Accept-Encoding');
                if (req.headers['if-none-match'] === asset.etag) return res.sendStatus(304);
                res.setHeader('Content-Type', asset.type + '; charset=utf-8');
                if (!acceptsGzip(req)) return res.end(asset.data);
                res.setHeader('Content-Encoding', 'gzip');
                return res.end(asset.gzip);
            }
            for (const route of routes) {
                const match = route.path.exec(req.path);
                if (!match || !(route.method === 'all' || route.method === req.method.toLowerCase()))
                    continue;
                req.params = match.groups || {};
                const chunks = [];
                let size = 0;
                for await (const chunk of req) {
                    if ((size += chunk.length) > 8000000)
                        return res.sendStatus(413);
                    chunks.push(chunk);
                }
                req.body = size ? JSON.parse(Buffer.concat(chunks)) : {};
                if (req.params.id && !authorize(req, res))
                    return res.sendStatus(403);
                return await route.handler(req, res);
            }
            res.sendStatus(404);
        }
        catch (e) {
            if (!res.headersSent)
                res.sendStatus(400);
            else
                res.end();
        }
    });
    server.listen(port, process.env.HOST || process.env.IP, () => console.log('Mirro listening on', server.address().port));
}

