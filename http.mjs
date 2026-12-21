import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const routes = [];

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
            const file = { '/': 'index.html', '/app.js': 'app.js', '/model.js': 'model.js', '/notifications.js': 'notifications.js', '/style.css': 'style.css' };
            if (Object.hasOwn(file, req.path)) {
                const name = file[req.path];
                res.setHeader('Content-Type', name.endsWith('js') ? 'text/javascript' : name.endsWith('css') ? 'text/css' : 'text/html; charset=utf-8');
                return res.end(readFileSync(new URL('./public/' + name, import.meta.url)));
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

