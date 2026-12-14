// Reads another program's memory, for single-player games that keep what's on screen
// nowhere else. It only opens the program with read access and never writes to it.
import koffi from "koffi";

const PROCESS_VM_READ = 0x0010;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const LIST_MODULES_ALL = 0x03;

let api;
function kernel() {
    if (api !== undefined) return api;
    try {
        const k32 = koffi.load("kernel32.dll");
        const psapi = koffi.load("psapi.dll");
        api = {
            open: k32.func("__stdcall", "OpenProcess", "intptr_t", ["uint32", "bool", "uint32"]),
            close: k32.func("__stdcall", "CloseHandle", "bool", ["intptr_t"]),
            read: k32.func("__stdcall", "ReadProcessMemory", "bool", ["intptr_t", "uintptr_t", "_Out_ uint8_t *", "size_t", "_Out_ size_t *"]),
            modules: psapi.func("__stdcall", "EnumProcessModulesEx", "bool", ["intptr_t", "_Out_ uint8_t *", "uint32", "_Out_ uint32 *", "uint32"])
        };
    } catch (err) {
        console.error("memory reading isn't available", err);
        api = null;
    }
    return api;
}

export class ProcessMemory {
    // Null when the program can't be opened (gone, or running as administrator).
    static open(pid) {
        const k = kernel();
        if (!k) return null;
        const handle = k.open(PROCESS_VM_READ | PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (!handle) return null;
        // The first module listed is the program itself, and its address is where its own memory starts.
        const modules = Buffer.alloc(8);
        const needed = [0];
        if (!k.modules(handle, modules, 8, needed, LIST_MODULES_ALL)) {
            k.close(handle);
            return null;
        }
        return new ProcessMemory(k, handle, Number(modules.readBigUInt64LE(0)));
    }

    constructor(k, handle, base) {
        this.k = k;
        this.handle = handle;
        this.base = base;
    }

    close() {
        if (this.handle) this.k.close(this.handle);
        this.handle = 0;
    }

    // Throws when the address can't be read, which ends that read cleanly.
    bytes(address, size) {
        if (!address) throw new Error("null address");
        const buffer = Buffer.alloc(size);
        const done = [0];
        if (!this.k.read(this.handle, address, buffer, size, done) || done[0] !== size) throw new Error(`can't read 0x${address.toString(16)}`);
        return buffer;
    }

    u32(address) { return this.bytes(address, 4).readUInt32LE(0); }
    i32(address) { return this.bytes(address, 4).readInt32LE(0); }
    i16(address) { return this.bytes(address, 2).readInt16LE(0); }
    f64(address) { return this.bytes(address, 8).readDoubleLE(0); }

    // A 32-bit game's pointer chain: start at an address, and before each offset follow the pointer there.
    chain(address, ...offsets) {
        for (const offset of offsets) address = this.u32(address) + offset;
        return address;
    }

    // A text in UTF-16, as Windows programs keep it, up to its ending zero.
    wstring(address, max = 128) {
        const buffer = this.bytes(address, max * 2);
        let end = 0;
        while (end < buffer.length && buffer.readUInt16LE(end)) end += 2;
        return buffer.toString("utf16le", 0, end);
    }
}
