// Errors nothing else caught, kept in error.log in the app's data folder
// (%APPDATA%\RPC Manager) so there is something to look at afterwards.
import fs from "node:fs";
import path from "node:path";
import { inspect } from "node:util";

const MAX_BYTES = 256 * 1024;

const describe = err => err instanceof Error ? String(err.stack || err.message) : inspect(err);

function entryFor(version, type, err, maxBytes) {
    const entry = Buffer.from(`[${new Date().toISOString()}] RPC Manager ${version} ${type}\n${describe(err)}\n\n`);
    // One huge error can't push out everything before it.
    const limit = Math.floor(maxBytes / 4);
    const cut = Buffer.from("\n...\n\n");
    return entry.length <= limit ? entry : Buffer.concat([entry.subarray(0, limit - cut.length), cut]);
}

// The newest half of the log, starting at a whole entry.
function newestHalf(file, maxBytes) {
    const old = fs.readFileSync(file);
    const start = old.indexOf("\n\n[", Math.max(0, old.length - Math.floor(maxBytes / 2)));
    return start === -1 ? Buffer.alloc(0) : old.subarray(start + 2);
}

// Returns log(type, err), which never throws and says whether the entry was written.
export function createErrorLog(dataDir, version, maxBytes = MAX_BYTES) {
    const file = path.join(dataDir, "error.log");
    return (type, err) => {
        try {
            const entry = entryFor(version, type, err, maxBytes);
            fs.mkdirSync(dataDir, { recursive: true });
            const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
            if (size + entry.length > maxBytes) fs.writeFileSync(file, Buffer.concat([newestHalf(file, maxBytes), entry]));
            else fs.appendFileSync(file, entry);
            return true;
        } catch {
            return false;
        }
    };
}
