// Memory offsets follow the open-source uhara Clickteam autosplitter layout.
import { ProcessMemory } from "./memory.js";

const COUNTER_TYPES = [5, 6, 7];   // Score, Lives and Counter objects

export class Clickteam {
    static attach(pid, pointers) {
        const memory = ProcessMemory.open(pid);
        if (!memory) return null;
        for (const offset of pointers) {
            const game = new Clickteam(memory, memory.base + offset);
            try {
                const build = memory.i32(memory.chain(game.mv, 0xC));
                if (build > 200 && build < 400) {
                    game.build = build;
                    game.names = game.objectNames();
                    return game;
                }
            } catch {}
        }
        memory.close();
        return null;
    }

    constructor(memory, mv) {
        this.memory = memory;
        this.mv = mv;
    }

    close() {
        this.memory.close();
    }

    objectNames() {
        const m = this.memory;
        const names = new Map();
        const count = m.i32(m.chain(this.mv, 0x190));
        for (let i = 0; i < count; i++) {
            const info = m.u32(m.chain(this.mv, 0x19C, i * 4));
            names.set(m.i16(info), m.wstring(m.u32(info + 0x10)));
        }
        return names;
    }

    frame() {
        const m = this.memory;
        return { index: m.i32(m.chain(this.mv, 0x1F0)), count: m.i32(m.chain(this.mv, 0xC4)) };
    }

    // Clickteam Fusion stores counter values bit-flipped (~raw = -raw - 1).
    counters() {
        const m = this.memory;
        const values = new Map();
        const header = this.mv + 4;
        const count = m.i32(m.chain(header, 0x54));
        for (let i = 0; i < count; i++) {
            let object;
            try {
                object = m.u32(m.chain(header, 0x8D0, i * 8));
                if (!object || !COUNTER_TYPES.includes(m.i16(object + 0x18))) continue;
                const value = object + (this.build < 292 ? 0x202 : 0x2B0);
                const raw = m.u32(value) === 0 ? m.i32(value + 8) : m.f64(value + 8);
                const name = this.names.get(m.i16(object + 0x12));
                if (name && !values.has(name)) values.set(name, -raw - 1);
            } catch {}
        }
        return values;
    }
}
