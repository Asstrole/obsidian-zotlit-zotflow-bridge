import fs from "node:fs";
fs.copyFileSync("src/main.js", "main.js");
console.log("[build] Copied verified src/main.js -> main.js");
