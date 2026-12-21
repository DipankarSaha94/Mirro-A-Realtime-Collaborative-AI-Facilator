export const types = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'];

export class Board {
    rows = new Map();
    clock = 0;
    apply(ops) {
        for (const { id, fields, t } of ops) {
            this.clock = Math.max(this.clock, t[0]);
            if (!this.rows.has(id))
                this.rows.set(id, { values: { id }, times: {} });
            const { values, times } = this.rows.get(id);
            for (const [key, value] of Object.entries(fields)) {
                const prev = times[key];
                if (!prev || t[0] > prev[0] || t[0] === prev[0] && t[1] > prev[1]) {
                    values[key] = value;
                    times[key] = t;
                }
            }
        }
    }
    get(id) { return this.rows.get(id)?.values; }
    list() { return Array.from(this.rows.values(), r => r.values).filter(o => o.type && !o.deleted); }
    snapshot() { return Array.from(this.rows); }
    load(rows) { this.rows = new Map(rows); this.clock = 0; for (const row of this.rows.values())
        for (const t of Object.values(row.times))
            this.clock = Math.max(this.clock, t[0]); }
    stamp(changes, actor) { return changes.map(({ id, fields }) => ({ id, fields, t: [++this.clock, actor] })); }
}

export function valid(fields) {
    return fields && typeof fields === 'object' && !Array.isArray(fields) && Object.entries(fields).every(([k, v]) => {
        if (k === 'type')
            return types.includes(v);
        if (k === 'diagram') return typeof v === 'string' && v.length <= 64;
        if (k === 'deleted')
            return typeof v === 'boolean';
        if (['x', 'y', 'w', 'h'].includes(k))
            return Number.isFinite(v) && Math.abs(v) < 1e8;
        return ['text', 'color', 'from', 'to'].includes(k) && typeof v === 'string' && v.length <= 20000;
    });
}
