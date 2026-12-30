import { parentPort, workerData } from "node:worker_threads";
import { atomIco } from "./atom-icon.js";

parentPort.postMessage(atomIco(workerData.accent));
