// Nusantara Crypto Current — sandbox entrypoint for predicted-crypto-week-02.
// The live bot runs on the entrant's machine (node/bot.mjs); this entrypoint
// only hands the bind receipt to the grader, byte for byte.
import { copyFileSync, mkdirSync } from "node:fs";

const title = "Nusantara Crypto Current";
const tagline = "vol-targeted perp trend basket with drawdown brake and daily banking";

mkdirSync("/output", { recursive: true });
copyFileSync("/bot/PREDICTED.json", "/output/PREDICTED.json");
console.log(`${title}: ${tagline}`);
console.log("PREDICTED.json copied to /output/PREDICTED.json");
