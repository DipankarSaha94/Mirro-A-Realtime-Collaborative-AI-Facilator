import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

async function readKey() {
    if (!process.stdin.isTTY) throw Error('Use an interactive terminal to enter your Gemini key.');
    // Terminal mode handles editing and paste. Discard the echo, including redraws.
    const silent = new Writable({write(chunk, encoding, done) { done(); }});
    const input = createInterface({input:process.stdin, output:silent, terminal:true, historySize:0});
    process.stdout.write('Paste your Gemini API key (hidden) and press Enter: ');
    input.on('SIGINT', () => input.close());
    try {
        return (await input.question('')).trim();
    } finally {
        input.close();
        process.stdout.write('\n');
    }
}

const key = process.env.GEMINI_API_KEY?.trim() || await readKey();
if (!key || /\s/.test(key)) throw Error('Enter one nonempty API key.');
process.env.GEMINI_API_KEY = key;
process.env.AI_PROVIDER = 'gemini';
process.env.HOST = '127.0.0.1';
process.env.ENABLE_EVAL = 'true';
await import('./server.mjs');
