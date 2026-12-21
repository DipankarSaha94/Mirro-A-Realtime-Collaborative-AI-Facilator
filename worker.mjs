import { parentPort, workerData } from 'node:worker_threads';
const { task, notes, prompt } = workerData;
import { generate } from './ai.mjs';

function local() {
    if (task === 'diagram') {
        if (/shorten/i.test(prompt))
            return { nodes: ['Client', 'API gateway', 'Short code service', 'URL database', 'Redirect cache'], edges: [[0, 1], [1, 2], [2, 3], [1, 4], [4, 3]] };
        const parts = prompt.split(/->|→|,| then /i).map(s => s.trim()).filter(Boolean);
        const nodes = parts.length > 1 ? parts : ['Client', prompt, 'Storage'];
        return { nodes, edges: nodes.slice(1).map((_, i) => [i, i + 1]) };
    }
    if (task === 'summary') {
        const lines = notes.map(n => n.text);
        const actions = lines.filter(s => /todo|fix|need|must|add|should|improve|action/i.test(s));
        return { summary: lines.slice(0, 5).join(' • ') || 'Empty board', actions: actions.length ? actions : ['Review priorities and assign owners'] };
    }
    const groups = new Map();
    const words = notes.map(n => n.text.toLowerCase().match(/[a-z]{4,}/g) || []);
    const freq = new Map();
    for (const row of words)
        for (const w of new Set(row))
            freq.set(w, (freq.get(w) || 0) + 1);
    notes.forEach(({ text, id }, i) => {
        const label = /slow|speed|latency|fast|performance/i.test(text) ? 'Performance' : /bug|error|crash|test/i.test(text) ? 'Reliability' : /design|layout|color|interface/i.test(text) ? 'Design' : words[i].sort((a, b) => freq.get(b) - freq.get(a))[0] || 'Ideas';
        if (!groups.has(label))
            groups.set(label, []);
        groups.get(label).push(id);
    });
    return { groups: Array.from(groups, ([label, ids]) => ({ label, ids })) };
}

parentPort.postMessage(await generate(workerData, local));
