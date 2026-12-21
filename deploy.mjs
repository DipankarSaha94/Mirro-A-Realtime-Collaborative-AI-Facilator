import { execFileSync } from 'node:child_process';
import { mkdirSync, lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const files = [
    'server.mjs', 'access.mjs', 'http.mjs', 'worker.mjs', 'ai.mjs', 'package.json', 'LICENSE',
    'public/index.html', 'public/style.css', 'public/app.js', 'public/model.js', 'public/notifications.js', 'public/dashboard.js',
    'public/drawing.js', 'public/export.js', 'public/pdf-lib.js', 'public/pdf-lib.LICENSE.txt'
];
const upload = process.argv[2] === '--upload';
const account = process.argv[3];
if (upload && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(account || '')) {
    throw Error('Usage: npm run deploy -- your-account-name');
}

for (const file of files) {
    if (!lstatSync(file).isFile()) throw Error('Expected regular file: ' + file);
}
const run = (cmd, args) => execFileSync(cmd, args, {stdio:'inherit'});
mkdirSync('dist', {recursive:true});
const archive = 'dist/mirro.tar.gz';
run('tar', ['-czf', archive, ...files]);
const contents = execFileSync('tar', ['-tzf',archive], {encoding:'utf8'}).trim().split(/\r?\n/);
if (contents.length !== files.length || files.some(f => !contents.includes(f))) throw Error('Unexpected archive contents');
console.log('Verified',archive, 'with', files.length, 'runtime files.');

if (upload) {
    const host = account + '@ssh-' + account + '.alwaysdata.net';
    const release = 'mirro-' + randomUUID();
    const path = '/home/' + account;
    // Stage a new directory before switching the symlink. Keep the previous release for rollback.
    run('scp', [archive, host + ':' + release + '.tar.gz']);
    run('ssh', [host, [
        'set -eu', 'umask 077', 'cd ' + path,
        'mkdir -p mirro-data mirro-releases',
        'mkdir mirro-releases/' + release,
        'tar -xzf ' + release + '.tar.gz -C mirro-releases/' + release,
        'NODEJS_VERSION=24 node --check mirro-releases/' + release + '/server.mjs',
        'NODEJS_VERSION=24 node -e "require(\'node:sqlite\')"',
        'if [ -e mirro-current ] && [ ! -L mirro-current ]; then echo "mirro-current must be a symlink"; exit 1; fi',
        'ln -s mirro-releases/' + release + ' ' + release + '.next',
        'mv -Tf ' + release + '.next mirro-current',
        'rm ' + release + '.tar.gz'
    ].join('\n')]);
    console.log('Upload complete. Configure or restart the Node.js site in Web > Sites.');
    console.log('Command: node ' + path + '/mirro-current/server.mjs');
    console.log('DB=' + path + '/mirro-data/mirro.sqlite');
    console.log('Health check: https://' + account + '.alwaysdata.net/healthz');
}
