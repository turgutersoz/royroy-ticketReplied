/*
 * Ticket transcript YEREL YEDEK — ana süreç (Node) tarafı.
 * Renderer'da dosya sistemine yazılamaz; burada (main) fetch + fs ile
 * Ticket Tool transcript dosyasını kullanıcının diskine kaydeder.
 * GitHub güncellemesi de burada çalışır: Discord CSP'sine takılmaz.
 */

const PLUGIN_REPO = "turgutersoz/royroy-ticketReplied";
const PLUGIN_BRANCH = "main";
const ALLOWED_FILE = /^[A-Za-z0-9._-]+\.(tsx?|css|json|ps1)$/;

function backupDir(dir?: string): string {
    const path = require("path");
    const os = require("os");
    const d = (dir && String(dir).trim()) ? String(dir).trim() : path.join(os.homedir(), "Desktop", "ticket-yedek");
    const fs = require("fs");
    fs.mkdirSync(d, { recursive: true });
    return d;
}

function safeName(name: string): string {
    return (name || "transcript.html").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 150);
}

// Bir URL'den (Ticket Tool transcript eki / linki) indirip diske yazar; kaydedilen tam yolu döner.
export async function saveTranscript(_: any, opts: { url: string; dir?: string; filename: string; indexLine?: string; }) {
    const fs = require("fs");
    const path = require("path");
    const base = backupDir(opts.dir);
    const res = await fetch(opts.url);
    if (!res.ok) throw new Error("indirme HTTP " + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error("boş dosya");
    const full = path.join(base, safeName(opts.filename));
    fs.writeFileSync(full, buf);
    if (opts.indexLine) { try { fs.appendFileSync(path.join(base, "index.txt"), opts.indexLine + "\n"); } catch { /* yut */ } }
    return full;
}

// Ek yoksa (sadece online link varsa) linki metin dosyasına ekler.
export async function saveLink(_: any, opts: { dir?: string; line: string; }) {
    const fs = require("fs");
    const path = require("path");
    const base = backupDir(opts.dir);
    fs.appendFileSync(path.join(base, "linkler.txt"), opts.line + "\n");
    return true;
}

function compareVersion(a: string, b: string): number {
    const pa = String(a || "0").split(".").map(n => parseInt(n, 10) || 0);
    const pb = String(b || "0").split(".").map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d;
    }
    return 0;
}

function githubHeaders() {
    return {
        "User-Agent": "TicketReplied-Updater",
        "Accept": "application/vnd.github+json, text/plain, */*",
        "Cache-Control": "no-cache"
    };
}

async function githubText(url: string): Promise<string> {
    const res = await fetch(url, { headers: githubHeaders() });
    if (!res.ok) throw new Error("GitHub HTTP " + res.status + " · " + url);
    return await res.text();
}

function rawUrl(file: string): string {
    return `https://raw.githubusercontent.com/${PLUGIN_REPO}/${PLUGIN_BRANCH}/${file}?t=${Date.now()}`;
}

function isVencordRoot(root: string): boolean {
    const fs = require("fs");
    const path = require("path");
    return fs.existsSync(path.join(root, "package.json"))
        && fs.existsSync(path.join(root, "scripts", "build", "build.mjs"))
        && fs.existsSync(path.join(root, "src", "userplugins"));
}

function vencordRoot(): string {
    const fs = require("fs");
    const path = require("path");
    const candidates: string[] = [];

    if (process.env.VENCORD_USER_DATA_DIR) candidates.push(process.env.VENCORD_USER_DATA_DIR);
    if (typeof __dirname === "string") {
        candidates.push(path.join(__dirname, ".."));
        candidates.push(__dirname);
    }

    try {
        const asar = path.join(path.dirname(process.execPath), "resources", "app.asar");
        if (fs.existsSync(asar)) {
            const text = fs.readFileSync(asar, "utf8");
            const m = text.match(/require\("([^"]+patcher\.js)"\)/);
            if (m) candidates.push(path.join(path.dirname(m[1].replace(/\\\\/g, "\\")), ".."));
        }
    } catch { /* asar okunamazsa diğer adaylar denenir */ }

    for (const c of candidates) {
        try {
            const root = path.resolve(c);
            if (isVencordRoot(root)) return root;
        } catch { /* sonraki aday */ }
    }
    throw new Error("Vencord kaynak klasörü bulunamadı. Güncelleme için kaynak kurulum gerekir.");
}

function pluginDir(): string {
    const path = require("path");
    return path.join(vencordRoot(), "src", "userplugins", "royroy-ticketReplied");
}

export async function checkPluginUpdate(_: any, opts: { currentVersion: string; }) {
    const raw = await githubText(rawUrl("version.json"));
    const remote = JSON.parse(raw);
    const remoteVersion = String(remote?.version || "").trim();
    if (!/^\d+\.\d+\.\d+$/.test(remoteVersion)) throw new Error("GitHub version.json geçersiz");
    const currentVersion = String(opts?.currentVersion || "0.0.0");
    return {
        currentVersion,
        remoteVersion,
        newer: compareVersion(remoteVersion, currentVersion) > 0,
        notes: String(remote?.notes || ""),
        repo: `https://github.com/${PLUGIN_REPO}`
    };
}

function copyDir(src: string, dest: string) {
    const fs = require("fs");
    const path = require("path");
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const from = path.join(src, entry.name);
        const to = path.join(dest, entry.name);
        if (entry.isDirectory()) copyDir(from, to);
        else fs.copyFileSync(from, to);
    }
}

export async function installPluginUpdate(_: any, opts: { currentVersion: string; force?: boolean; }) {
    const fs = require("fs");
    const path = require("path");
    const os = require("os");
    const { spawn } = require("child_process");

    const info = await checkPluginUpdate(_, opts);
    if (!info.newer && !opts?.force) return { ok: false, reason: "already-latest", ...info };

    const raw = await githubText(rawUrl("version.json"));
    const remote = JSON.parse(raw);
    const files: string[] = Array.isArray(remote.files) ? remote.files.map((f: any) => String(f)) : [];
    if (!files.includes("index.tsx") || !files.includes("native.ts") || !files.includes("update-apply.ps1")) {
        throw new Error("GitHub dosya listesi eksik");
    }
    for (const file of files) {
        if (!ALLOWED_FILE.test(file)) throw new Error("İzin verilmeyen dosya: " + file);
    }

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ticketreplied-dl-"));
    for (const file of files) {
        const body = await githubText(rawUrl(file));
        if (!body.trim()) throw new Error("Boş dosya: " + file);
        fs.writeFileSync(path.join(tempRoot, file), body, "utf8");
    }

    const indexSrc = fs.readFileSync(path.join(tempRoot, "index.tsx"), "utf8");
    const nativeSrc = fs.readFileSync(path.join(tempRoot, "native.ts"), "utf8");
    const versionSrc = fs.readFileSync(path.join(tempRoot, "version.ts"), "utf8");
    if (!indexSrc.includes("name: \"TicketReplied\"")) throw new Error("İndirilen index.tsx TicketReplied değil");
    if (!nativeSrc.includes("saveTranscript") || !nativeSrc.includes("checkPluginUpdate")) throw new Error("İndirilen native.ts eksik");
    if (!versionSrc.includes(`PLUGIN_VERSION = "${info.remoteVersion}"`)) throw new Error("İndirilen sürüm numarası uyuşmuyor");

    const root = vencordRoot();
    const dest = pluginDir();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = path.join(os.tmpdir(), "ticketreplied-backup-" + stamp);
    if (fs.existsSync(dest)) copyDir(dest, backup);
    fs.mkdirSync(dest, { recursive: true });
    for (const file of files) {
        fs.copyFileSync(path.join(tempRoot, file), path.join(dest, file));
    }

    const relaunch: string[] = [];
    try {
        const { execSync } = require("child_process");
        const list = String(execSync("powershell -NoProfile -Command \"Get-Process -Name Discord,DiscordCanary,DiscordPTB -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name -Unique\"", { encoding: "utf8" }));
        for (const name of ["Discord", "DiscordCanary", "DiscordPTB"]) {
            if (list.includes(name)) relaunch.push(name);
        }
    } catch { /* süreç listesi alınamazsa açık olanlar yine de güncelleyici tarafından kapatılır */ }

    const jobFile = path.join(os.tmpdir(), "ticketreplied-update-job.json");
    const logFile = path.join(os.tmpdir(), "ticketreplied-update.log");
    const readyFile = path.join(os.tmpdir(), "ticketreplied-update-ready.txt");
    fs.writeFileSync(jobFile, JSON.stringify({ relaunch, remoteVersion: info.remoteVersion, backup }, null, 2), "utf8");
    try { fs.unlinkSync(readyFile); } catch { /* yoktu */ }

    // Güncelleyici kendini Discord'dan bağımsız bir sürece taşır ve hazır olunca readyFile'ı yazar.
    // Discord'u O kapatır: burada kapatırsak güncelleyici Discord'la birlikte ölebilir.
    const script = path.join(dest, "update-apply.ps1");
    let spawnError = "";
    const child = spawn("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-File", script,
        "-VencordRoot", root,
        "-BackupDir", backup,
        "-PluginDir", dest,
        "-JobFile", jobFile,
        "-LogFile", logFile,
        "-ReadyFile", readyFile
    ], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        cwd: root
    });
    child.on("error", (e: any) => { spawnError = String(e?.message ?? e); });
    child.unref();

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        if (fs.existsSync(readyFile)) return { ok: true, restarting: true, logFile, ...info };
        if (spawnError) break;
        await new Promise(r => setTimeout(r, 300));
    }
    return {
        ok: false,
        reason: "launcher-failed",
        detail: spawnError || "güncelleyici 15 sn içinde başlamadı (antivirüs PowerShell'i engellemiş olabilir)",
        logFile,
        ...info
    };
}

export async function quitDiscordForUpdate() {
    const { app } = require("electron");
    setTimeout(() => {
        try { app.exit(0); } catch { try { app.quit(); } catch { /* yut */ } }
    }, 600);
    return true;
}
