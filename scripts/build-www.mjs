// Copies the web app into www/ so Capacitor can bundle it into the iPhone and Android apps.
// The website itself (GitHub Pages) keeps serving the files from the repository root.
import { cpSync, mkdirSync, rmSync } from "node:fs";

const files = ["index.html", "styles.css", "app.js", "sources.js", "scan.js", "sync.js", "sw.js", "manifest.webmanifest"];
rmSync("www", { recursive: true, force: true });
mkdirSync("www");
for (const f of files) cpSync(f, `www/${f}`);
cpSync("icons", "www/icons", { recursive: true });
console.log("Copied the app into www/");
