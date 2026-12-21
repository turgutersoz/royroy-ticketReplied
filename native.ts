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

// raw.githubusercontent dosyaları 5 dk önbellekte tutar ve ?t= gibi parametreleri YOK SAYAR: art arda
// yayında version.json yeni, version.ts eski gelebiliyordu. Bu yüzden önce dalın son commit'i (SHA)
// alınır ve tüm dosyalar o commit'ten indirilir: hepsi aynı anlık görüntüden gelir.
async function latestRef(): Promise<string> {
    try {
        const res = await fetch(`https://api.github.com/repos/${PLUGIN_REPO}/commits/${PLUGIN_BRANCH}`, {
            headers: { ...githubHeaders(), "Accept": "application/vnd.github.sha" }
        });
        if (res.ok) {
            const sha = (await res.text()).trim();
            if (/^[0-9a-f]{40}$/.test(sha)) return sha;
        }
    } catch { /* API'ye ulaşılamazsa dal adıyla devam */ }
    return PLUGIN_BRANCH;
}

function rawUrl(file: string, ref: string): string {
    return `https://raw.githubusercontent.com/${PLUGIN_REPO}/${ref}/${file}`;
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

export async function checkPluginUpdate(_: any, opts: { currentVersion: string; }, ref?: string) {
    ref ??= await latestRef();
    const raw = await githubText(rawUrl("version.json", ref));
    const remote = JSON.parse(raw);
    const remoteVersion = String(remote?.version || "").trim();
    if (!/^\d+\.\d+\.\d+$/.test(remoteVersion)) throw new Error("GitHub version.json geçersiz");
    const currentVersion = String(opts?.currentVersion || "0.0.0");
    return {
        currentVersion,
        remoteVersion,
        newer: compareVersion(remoteVersion, currentVersion) > 0,
        notes: String(remote?.notes || ""),
        repo: `https://github.com/${PLUGIN_REPO}`,
        ref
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

    const ref = await latestRef();
    const info = await checkPluginUpdate(_, opts, ref);
    if (!info.newer && !opts?.force) return { ok: false, reason: "already-latest", ...info };

    const raw = await githubText(rawUrl("version.json", ref));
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
        const body = await githubText(rawUrl(file, ref));
        if (!body.trim()) throw new Error("Boş dosya: " + file);
        fs.writeFileSync(path.join(tempRoot, file), body, "utf8");
    }

    const indexSrc = fs.readFileSync(path.join(tempRoot, "index.tsx"), "utf8");
    const nativeSrc = fs.readFileSync(path.join(tempRoot, "native.ts"), "utf8");
    const versionSrc = fs.readFileSync(path.join(tempRoot, "version.ts"), "utf8");
    if (!indexSrc.includes("name: \"TicketReplied\"")) throw new Error("İndirilen index.tsx TicketReplied değil");
    if (!nativeSrc.includes("saveTranscript") || !nativeSrc.includes("checkPluginUpdate")) throw new Error("İndirilen native.ts eksik");
    if (!versionSrc.includes(`PLUGIN_VERSION = "${info.remoteVersion}"`)) {
        const got = versionSrc.match(/PLUGIN_VERSION = "([^"]+)"/)?.[1] ?? "?";
        throw new Error(`İndirilen sürüm numarası uyuşmuyor (version.json ${info.remoteVersion}, version.ts ${got}). GitHub önbelleği olabilir: birkaç dakika sonra tekrar dene.`);
    }

    const root = vencordRoot();
    const dest = pluginDir();
    const logFile = path.join(os.tmpdir(), "ticketreplied-update.log");
    const log = (msg: string) => { try { fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`); } catch { /* yut */ } };
    log(`Güncelleme başladı: ${info.currentVersion} -> ${info.remoteVersion} (ref ${ref}) kök=${root}`);

    // Node önceden bulunmalı: bulunamazsa dosyalara HİÇ dokunmadan dur
    const node = findNode();
    if (!node) {
        log("Node.js bulunamadı");
        throw new Error("Node.js bulunamadı. Güncelleme için Node.js 22+ kurulu olmalı (nodejs.org), sonra Discord'u yeniden aç.");
    }
    log("Node: " + node);

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = path.join(os.tmpdir(), "ticketreplied-backup-" + stamp);
    if (fs.existsSync(dest)) copyDir(dest, backup);
    fs.mkdirSync(dest, { recursive: true });
    for (const file of files) {
        fs.copyFileSync(path.join(tempRoot, file), path.join(dest, file));
    }
    log("Dosyalar kopyalandı, derleniyor");

    // Vencord'un kendi güncelleyicisi gibi: derleme Discord AÇIKKEN, Discord'un içinden yapılır.
    // (Eskiden ayrı bir PowerShell betiği vardı; antivirüs / çalıştırma ilkesi onu engelleyebiliyordu.)
    try {
        await runBuild(node, root, log);
    } catch (e: any) {
        const msg = String(e?.message ?? e);
        log("Derleme başarısız: " + msg + " - eski sürüm geri yükleniyor");
        try { if (fs.existsSync(backup)) copyDir(backup, dest); await runBuild(node, root, log); } catch (e2: any) { log("Geri yükleme derlemesi: " + (e2?.message ?? e2)); }
        throw new Error("Derleme başarısız, eski sürüm geri yüklendi: " + msg.slice(0, 300) + " · Günlük: " + logFile);
    }
    log("Derleme tamam");
    return { ok: true, restartNeeded: true, logFile, ...info };
}

// Node.js yolu: PATH + yaygın kurulum yerleri (Discord, Node kurulmadan önce açıldıysa PATH'i eski olabilir)
function findNode(): string | null {
    const fs = require("fs");
    const path = require("path");
    const env = process.env;
    const dirs = [
        ...String(env.PATH ?? env.Path ?? "").split(path.delimiter),
        env.ProgramFiles && path.join(env.ProgramFiles, "nodejs"),
        env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "nodejs"),
        env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "nodejs"),
        env.NVM_SYMLINK,
        env.APPDATA && path.join(env.APPDATA, "npm"),
    ].filter(Boolean) as string[];
    const exe = process.platform === "win32" ? "node.exe" : "node";
    for (const d of dirs) {
        try {
            const p = path.join(d.replace(/^"|"$/g, ""), exe);
            if (fs.existsSync(p)) return p;
        } catch { /* sonraki */ }
    }
    return null;
}

function runBuild(node: string, root: string, log: (m: string) => void): Promise<void> {
    const { execFile } = require("child_process");
    const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" };
    delete env.ELECTRON_RUN_AS_NODE;
    return new Promise((resolve, reject) => {
        execFile(node, ["scripts/build/build.mjs"], {
            cwd: root,
            timeout: 5 * 60_000,
            maxBuffer: 32 * 1024 * 1024,
            windowsHide: true,
            env
        }, (err: any, stdout: string, stderr: string) => {
            const out = (String(stdout ?? "") + "\n" + String(stderr ?? "")).trim();
            if (out) log(out.split(/\r?\n/).slice(-15).join("\n"));
            if (err || /Build failed/i.test(String(stderr ?? ""))) {
                const tail = String(stderr || err?.message || "").trim().split(/\r?\n/).slice(-3).join(" | ");
                reject(new Error(tail || "derleme hatası"));
            } else resolve();
        });
    });
}

// Derleme bittikten sonra Discord'u yeniden başlatır (yeni sürüm ancak böyle yüklenir)
export async function relaunchDiscord() {
    const { app } = require("electron");
    setTimeout(() => {
        try { app.relaunch(); app.exit(0); } catch { try { app.quit(); } catch { /* yut */ } }
    }, 800);
    return true;
}
