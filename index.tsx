/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import ErrorBoundary from "@components/ErrorBoundary";
import { closeModal, openModal } from "@utils/modal";
import definePlugin, { PluginNative } from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
    AuthenticationStore,
    ChannelStore,
    GuildChannelStore,
    GuildMemberStore,
    GuildRoleStore,
    GuildStore,
    Menu,
    MessageStore,
    PermissionsBits,
    PermissionStore,
    Alerts,
    ContextMenuApi,
    Modal,
    PresenceStore,
    TextInput,
    ReadStateStore,
    ReactDOM,
    createRoot,
    NavigationRouter,
    RestAPI,
    SelectedChannelStore,
    SelectedGuildStore,
    showToast,
    UserStore,
    VoiceStateStore,
    useEffect,
    useRef,
    useState,
    useStateFromStores,
} from "@webpack/common";

import { applyTicketTheme, LAST_VERSION_KEY, ONLY_GUILD_ID, PLUGIN_NOTES, playWelcomeSplash, settings, UPDATED_AT_KEY } from "./settings";
import { removeSplash } from "./splash";
import managedStyle from "./styles.css?managed";
import { PLUGIN_VERSION } from "./version";

/*
 * Durumlar:
 *  none     -> hiçbir staff (sen dahil) cevap vermemiş            (kırmızı)
 *  mine     -> sen cevap verdin, son söz staff'ta                 (yeşil)
 *  staff    -> başka staff cevap verdi, sen yazmadın, son söz staff'ta (mavi)
 *  awaiting -> staff cevap vermiş ama son mesaj müşteriden        (turuncu)
 *  button   -> son hareket bir bot butonuna basılması: kullanıcı bastıysa pembe + K, yetkili bastıysa mor + Y
 *  closed   -> staff kapanış mesajını attı ("ticket'ı sonlandırıyorum")  (gri)
 *  unknown  -> mesajlar henüz yüklenmedi                          (işaret yok)
 */
type TicketState = "none" | "mine" | "staff" | "awaiting" | "button" | "closed" | "unknown";

const GuildActions: { requestMembersById?: (guildId: string, userIds: string[], presences?: boolean) => void; } =
    findByPropsLazy("requestMembersById");


// ---------------------------------------------------------------- re-render

const listeners = new Set<() => void>();
let memoEpoch = 0; // durum önbelleği: veri değişince artar
function bump() {
    memoEpoch++;
    for (const l of listeners) l();
    scheduleCounters();
}
function useRevision() {
    const [rev, set] = useState(0);
    useEffect(() => {
        const fn = () => set(x => x + 1);
        listeners.add(fn);
        return () => { listeners.delete(fn); };
    }, []);
    return rev;
}

// ---------------------------------------------------------------- helpers

function isGuildEnabled(guildId: string | null | undefined) {
    return guildId === ONLY_GUILD_ID;
}

/**
 * Sabitlenmiş/önemli ticket: kategorisiz VE adı değiştirilmiş (ör. "ticket-18826-iade").
 * Düz "ticket-22501" kategorisizse bu sabit değil: kategori 50 kanal sınırına dolunca yeni ticketler kategorisiz açılıyor.
 */
function isPinnedTicket(channel: Channel) {
    return !channel.parent_id && !/^\D*\d+$/.test(channel.name);
}

// ---- Yerel (sadece bende görünen) sabitleme + ad değiştirme ----
// Vencord ayar deposuna HER ZAMAN düz (proxy olmayan) nesne yazılır; yoksa kayıt sessizce düşer.
function isLocalPinned(id: string) {
    return !!(settings.store.localPins as Record<string, true> | undefined)?.[id];
}
function toggleLocalPin(id: string) {
    const p: Record<string, true> = {};
    for (const [k, v] of Object.entries(settings.store.localPins ?? {})) if (v) p[String(k)] = true;
    if (p[id]) delete p[id]; else p[id] = true;
    settings.store.localPins = p;
    bump();
}
function localNameOf(id: string) {
    const n = (settings.store.localNames as Record<string, string> | undefined)?.[id];
    return n ? String(n) : "";
}
function setLocalName(id: string, name: string) {
    const o: Record<string, string> = {};
    for (const [k, v] of Object.entries(settings.store.localNames ?? {})) if (v) o[String(k)] = String(v);
    const t = (name ?? "").trim();
    if (t) o[id] = t; else delete o[id];
    settings.store.localNames = o;
    bump();
}
/** Listede gösterilecek ad: yerel ad varsa o, yoksa gerçek kanal adı. */
function displayNameOf(channel: Channel) {
    return localNameOf(channel.id) || channel.name;
}

/** quickChannel: virgül/satır ile ayrılmış kanal listesi. Her öğe "Etiket=kanal-adı" ya da düz "kanal-adı". */
function parseQuickChannels(raw: string | undefined) {
    return (raw || "").split(/[,\n]/).map(s => s.trim()).filter(Boolean).map(entry => {
        const eq = entry.indexOf("=");
        if (eq > 0) return { label: entry.slice(0, eq).trim(), name: entry.slice(eq + 1).trim().replace(/^#/, "") };
        const name = entry.replace(/^#/, "");
        return { label: "# " + name, name };
    });
}
function gotoChannelByName(guildId: string, name: string) {
    const want = name.toLowerCase();
    const data: any = GuildChannelStore.getChannels(guildId);
    for (const entry of data?.SELECTABLE ?? []) {
        const c = entry?.channel as Channel | undefined;
        if (c?.name?.toLowerCase() === want) { NavigationRouter.transitionTo(`/channels/${guildId}/${c.id}`); return; }
    }
    Alerts.show({ title: "Kanal bulunamadı", body: `"${name}" adında bir kanal bulunamadı.` });
}
type QuickCh = { label: string; name: string; };
const getQuickList = (): QuickCh[] => parseQuickChannels(settings.store.quickChannel);
function setQuickList(list: QuickCh[]) {
    // quickChannel düz bir string; "Etiket=kanal" ya da düz "kanal" olarak serialize et (varsayılan etiket "# kanal" ise düz yaz)
    settings.store.quickChannel = list
        .map(q => (q.label && q.label !== "# " + q.name) ? `${q.label}=${q.name}` : q.name)
        .join(", ");
    bump();
}
function addQuickChannel(label: string, name: string) {
    const n = name.trim().replace(/^#/, "");
    if (!n) return;
    const list = getQuickList();
    list.push({ name: n, label: label.trim() || ("# " + n) });
    setQuickList(list);
}
function removeQuickChannel(index: number) {
    const list = getQuickList();
    if (index < 0 || index >= list.length) return;
    list.splice(index, 1);
    setQuickList(list);
}
/** Sunucudaki yazılabilir kanalları (kategoriler hariç) adlarıyla listeler — öneri için. */
function guildChannelList(guildId: string): Channel[] {
    const data: any = GuildChannelStore.getChannels(guildId);
    const out: Channel[] = [];
    const seen = new Set<string>();
    for (const key of Object.keys(data ?? {})) {
        const arr = data[key];
        if (!Array.isArray(arr)) continue;
        for (const entry of arr) {
            const c = entry?.channel as Channel | undefined;
            if (c?.name && c.type !== 4 && !seen.has(c.id)) { seen.add(c.id); out.push(c); }
        }
    }
    return out;
}

function isTicketChannel(channel: Channel | null | undefined): channel is Channel {
    if (!channel?.name || !isGuildEnabled(channel.guild_id)) return false;
    const prefix = (settings.store.prefix || "ticket-").toLowerCase();
    const name = channel.name.toLowerCase();
    if (!name.startsWith(prefix)) return false;
    // "ticket-olustur", "ticket-v2" gibi bilgi kanallarını dışarıda bırak
    if (settings.store.requireNumber !== false && !/^\d/.test(name.slice(prefix.length))) return false;
    return true;
}

/** Discord store kaydı ve REST ham mesajı için ortak, küçük biçim. */
interface Msg {
    id: string;
    type: number;
    authorId: string;
    authorName: string;
    authorAvatar?: string;
    ts: number;
    bot: boolean;
    actorId?: string;   // bot mesajıysa komutu çalıştıran kişi
    actorName?: string;
    actorAvatar?: string;
    viaButton: boolean; // bot mesajı bir butona (component) basılınca geldi
    title?: string;     // o bot cevabının başlığı -> basılan butonun adı
    text: string;       // kapanış mesajı tespiti için sadeleştirilmiş içerik
    embedText?: string; // bot mesajının tüm metni (embed/kart dahil) -> bot kapanış tespiti
    preview: string;    // ticket masası paneli için kısa, orijinal metin
    pending: boolean;
    mentions?: string[];     // etiketlenen kişiler (kullanıcı id)
    mentionRoles?: string[]; // etiketlenen roller
    handoff?: Handoff;       // ticket aktarma / boşa bırakma mesajı
}

/** Eski sürümde kanala düşmüş aktarma / boşa bırakma mesajları (yalnız geçmişi okumak için; artık gönderilmez) */
type Handoff = { type: "release"; } | { type: "transfer"; to: string; };

function handoffOf(content: unknown): Handoff | undefined {
    if (typeof content !== "string") return undefined;
    if (content.includes("Bu ticket yeniden sıraya alındı")) return { type: "release" };
    const t = /Bu ticket <@!?(\d{15,21})> yetkilisine aktarıldı/.exec(content);
    if (t) return { type: "transfer", to: t[1] };
    return undefined;
}

const COUNTED_TYPES = new Set([0, 19, 20, 23]); // normal, yanıt, slash komut, context menü komutu

/** Bot cevabındaki ilk başlığı bul (components v2 metni, embed başlığı veya içerik). */
function findTitle(m: any): string | undefined {
    let found: string | undefined;
    const walk = (x: any) => {
        if (found || !x || typeof x !== "object") return;
        if (Array.isArray(x)) { x.forEach(walk); return; }
        if (x.type === 10 && typeof x.content === "string" && x.content.trim()) {
            const line = x.content.trim().split("\n")[0];
            if (/^#{1,3}\s/.test(line)) { found = line.replace(/^#+\s*/, ""); return; }
        }
        walk(x.components);
        walk(x.accessory);
    };
    walk(m.components);
    if (!found) found = m.embeds?.[0]?.rawTitle ?? m.embeds?.[0]?.title;
    if (!found && typeof m.content === "string") found = m.content.split("\n")[0].replace(/^#+\s*/, "") || undefined;
    return found?.replace(/\*\*/g, "").slice(0, 60);
}

function avatarOf(u: any, guildId?: string): string | undefined {
    if (!u?.id) return undefined;
    try {
        if (typeof u.getAvatarURL === "function") return u.getAvatarURL(guildId, 32);
        const cached = UserStore.getUser(u.id);
        if (cached) return cached.getAvatarURL(guildId, 32);
        if (u.avatar) return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.webp?size=32`;
        return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`;
    } catch {
        return undefined;
    }
}

/** Küçük harf (Türkçe), kesme işaretleri ve fazla boşluk temizlenir: "Ticket’ı" -> "ticketı" */
function simplify(t: string) {
    return (t || "").toLocaleLowerCase("tr").replace(/['’`´]/g, "").replace(/\s+/g, " ").trim();
}

function closingPhrases() {
    return (settings.store.closingPhrases || "")
        .split(/[\n,;]/)
        .map(simplify)
        .filter(Boolean);
}

function botClosingPhrases() {
    return (settings.store.botClosingPhrases || "")
        .split(/[\n,;]/)
        .map(simplify)
        .filter(Boolean);
}

// "kapatmayın / kapatılmasın" gibi, bir ticketin otomatik/toplu kapatmaya girmemesi için
// yetkilinin yazdığı koruma ifadeleri. Biri bile geçiyorsa o ticket toplu kapatmada atlanır.
function noClosePhrases() {
    return (settings.store.noClosePhrases || "")
        .split(/[\n,;]/)
        .map(simplify)
        .filter(Boolean);
}

/** Mesajın tüm metni: içerik + embed (başlık/açıklama/alan/footer/author) + components-v2 metinleri.
 *  Derin tarama: modern botlar kapanış uyarısını components-v2 kartı olarak atıyor; metni her yere gömülü
 *  olabileceğinden embed/components içinde tüm metin alanlarını toplarız (sadeleştirilmiş). */
function messageFullText(m: any): string {
    const parts: string[] = [];
    if (typeof m.content === "string" && m.content) parts.push(m.content);
    const TEXT_KEYS = ["content", "title", "rawTitle", "description", "rawDescription", "name", "rawName", "value", "rawValue", "label", "text", "placeholder"];
    const seen = new Set<any>();
    const walk = (x: any, depth: number) => {
        if (!x || typeof x !== "object" || depth > 10 || seen.has(x)) return;
        seen.add(x);
        if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return; }
        for (const k of TEXT_KEYS) {
            const v = x[k];
            if (typeof v === "string" && v) parts.push(v);
        }
        if (x.footer && typeof x.footer.text === "string") parts.push(x.footer.text);
        if (x.author && typeof x.author.name === "string") parts.push(x.author.name);
        for (const k of ["embeds", "components", "accessory", "fields", "items"]) walk(x[k], depth + 1);
    };
    walk(m.embeds, 0);
    walk(m.components, 0);
    return simplify(parts.join(" "));
}

function toMs(t: any) {
    if (t == null) return 0;
    const n = typeof t === "string" ? Date.parse(t) : +t;
    return Number.isFinite(n) ? n : 0;
}

function previewOf(m: any) {
    const t = (typeof m.content === "string" ? m.content : "").replace(/\s+/g, " ").trim();
    if (t) return t.slice(0, 140);
    if (m.attachments?.length) return "📎 dosya/görsel";
    if (m.stickerItems?.length || m.sticker_items?.length) return "🏷️ çıkartma";
    return "";
}

/** Mesajda etiketlenen kişi ve roller: mesajın kendi listesi + metindeki <@id> / <@&id> */
function mentionsOf(m: any) {
    const users = new Set<string>();
    const roles = new Set<string>();
    for (const x of m.mentions ?? []) { const id = typeof x === "string" ? x : x?.id; if (id) users.add(id); }
    for (const x of m.mentionRoles ?? m.mention_roles ?? []) if (typeof x === "string") roles.add(x);
    const c = typeof m.content === "string" ? m.content : "";
    for (const x of c.matchAll(/<@!?(\d{15,21})>/g)) users.add(x[1]);
    for (const x of c.matchAll(/<@&(\d{15,21})>/g)) roles.add(x[1]);
    return { users: [...users], roles: [...roles] };
}

function normalize(m: any): Msg | null {
    if (!m?.author?.id) return null;
    const meta = m.interactionMetadata ?? m.interaction_metadata;
    const iu = meta?.user ?? m.interaction?.user;
    const viaButton = meta?.type === 3; // MESSAGE_COMPONENT (buton / seçim menüsü)
    const men = mentionsOf(m);
    const bot = !!(m.author.bot || m.author.system || m.webhookId || m.webhook_id);
    return {
        id: m.id,
        type: m.type ?? 0,
        authorId: m.author.id,
        authorName: m.author.globalName ?? m.author.global_name ?? m.author.username ?? "?",
        authorAvatar: avatarOf(m.author),
        ts: toMs(m.timestamp),
        bot,
        actorId: iu?.id,
        actorName: iu?.globalName ?? iu?.global_name ?? iu?.username,
        actorAvatar: avatarOf(iu),
        viaButton,
        text: simplify(typeof m.content === "string" ? m.content : ""),
        // bot mesajlarının metni çoğu zaman embed/kart içinde: kapanış tespiti için ayrı tut
        embedText: bot ? messageFullText(m) : undefined,
        title: (viaButton || bot) ? findTitle(m) : undefined,
        preview: previewOf(m),
        pending: !!(m.state && m.state !== "SENT"),
        mentions: men.users.length ? men.users : undefined,
        mentionRoles: men.roles.length ? men.roles : undefined,
        handoff: m.author.bot ? undefined : handoffOf(m.content),
    };
}

// ---------------------------------------------------------------- staff

// Discord yüklenmeden PermissionsBits okunamaz: ilk kullanımda hesapla (aksi halde Vencord açılışta çöker)
let staffPermsCache: bigint | null = null;
function staffPerms() {
    if (staffPermsCache == null) {
        const P = PermissionsBits;
        staffPermsCache = [
            P.ADMINISTRATOR, P.MANAGE_GUILD, P.MANAGE_CHANNELS, P.MANAGE_ROLES,
            P.MANAGE_MESSAGES, P.MODERATE_MEMBERS, P.KICK_MEMBERS, P.BAN_MEMBERS,
        ].reduce((x, y) => x | BigInt(y), 0n);
    }
    return staffPermsCache;
}

const missingMembers = new Map<string, Set<string>>();
let memberFlushTimer: ReturnType<typeof setTimeout> | null = null;
// Üye isteği eksik üye çözülene kadar belirli aralıklarla TEKRAR edilir.
// (Eski sürüm bir kez isteyip bırakıyordu; yoğunlukta Discord toplu isteğe eksik cevap
//  verince o yetkili oturum boyunca "staff" sayılmıyor, cevabı yok sayılıyor,
//  ticket kalıcı "cevapsız" görünüyordu.)
const requestedMembers = new Map<string, number>(); // anahtar -> son istek zamanı
const MEMBER_RETRY_MS = 45000;

function requestMember(guildId: string, userId: string) {
    const key = guildId + ":" + userId;
    const now = Date.now();
    const last = requestedMembers.get(key);
    if (last != null && now - last < MEMBER_RETRY_MS) return;
    requestedMembers.set(key, now);
    let set = missingMembers.get(guildId);
    if (!set) missingMembers.set(guildId, set = new Set());
    set.add(userId);
    memberFlushTimer ??= setTimeout(() => {
        memberFlushTimer = null;
        for (const [gid, ids] of missingMembers) {
            try { GuildActions.requestMembersById?.(gid, [...ids], false); } catch { /* yoksay */ }
        }
        missingMembers.clear();
    }, 300);
}

/**
 * Önceki sürümde PermissionStore.can(..., userId) kullanılıyordu; o fonksiyon
 * userId almaz, hep SENİN yetkine bakar. Burada kişinin kendi rollerinden hesaplanır.
 */
// Bir kez "staff" olduğu doğrulanan kişi hatırlanır: yoğunlukta üyesi bellekten düşse de
// cevabı "yetkili cevabı" sayılsın (yoksa ticket yanlışlıkla cevapsız görünür).
const confirmedStaff = new Set<string>(); // anahtar: guildId:userId

function isStaff(guildId: string, userId: string) {
    const key = guildId + ":" + userId;
    if (confirmedStaff.has(key)) return true;

    const guild = GuildStore.getGuild(guildId);
    if (guild?.ownerId === userId) { confirmedStaff.add(key); return true; }

    const member = GuildMemberStore.getMember(guildId, userId);
    if (!member) {
        requestMember(guildId, userId);
        return false;
    }

    const staffRoles = settings.store.staffRoles || {};
    if (member.roles?.some((r: string) => staffRoles[r])) { confirmedStaff.add(key); return true; }

    if (settings.store.usePermissionStaff !== false) {
        let perms = 0n;
        for (const roleId of [guildId, ...(member.roles ?? [])]) {
            const p = (GuildRoleStore as any).getRole?.(guildId, roleId)?.permissions;
            if (p != null) perms |= BigInt(p);
        }
        if (perms & staffPerms()) { confirmedStaff.add(key); return true; }
    }
    return false;
}

// ---------------------------------------------------------------- mesaj kaynağı

/** Açılmamış kanallar için REST ile çekilen son mesajlar (eskiden yeniye). */
const restCache = new Map<string, Msg[]>();
const FETCH_LIMIT = 50;
const FETCH_GAP_MS = 220;     // her işçinin istekleri arası bekleme (429 olursa worker kendini geri çeker)
const FETCH_WORKERS = 5;      // aynı anda kaç kanal çekilir (Discord'un kanal başına limiti ayrı)
const queue: string[] = [];
const queued = new Set<string>();
let workers = 0;
/** Bu oturumda REST ile tazelenen kanallar (diskten gelen önbellek eski olabilir). */
const fresh = new Set<string>();

// ---- kalıcı önbellek: Discord açılınca renkler beklemeden gelsin
const CACHE_KEY = "royroy-TicketReplied_cache_v1";
const CACHE_MAX_CHANNELS = 300;
const CACHE_MAX_AGE = 7 * 24 * 3600_000;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleCacheSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        const now = Date.now();
        const out: Record<string, { at: number; msgs: Msg[]; }> = {};
        const ids = [...restCache.keys()].slice(-CACHE_MAX_CHANNELS);
        for (const id of ids) {
            if (!ChannelStore.getChannel(id)) continue; // silinmiş/kapanmış ticket
            out[id] = { at: now, msgs: restCache.get(id)!.slice(-FETCH_LIMIT) };
        }
        DataStore.set(CACHE_KEY, out).catch(() => { /* yoksay */ });
    }, 5000);
}

async function loadCache() {
    try {
        const data: Record<string, { at: number; msgs: Msg[]; }> | undefined = await DataStore.get(CACHE_KEY);
        if (!data) return;
        const now = Date.now();
        for (const [id, e] of Object.entries(data)) {
            if (!e?.msgs || now - e.at > CACHE_MAX_AGE || restCache.has(id)) continue;
            restCache.set(id, e.msgs);
        }
        bump();
    } catch { /* önbellek yoksa normal yükleme */ }
}

// ---- yerel "sessiz" handoff: "müşteriye mesaj gönder" kapalıyken yapılan boşa düşürme/aktarma.
// Kanala mesaj GİTMEZ; sadece SENİN panelini etkiler (kalıcı; reload'da da durur). Yeni gerçek
// hareket olunca kendiliğinden geçersizleşir.
type LocalHO = { type: "release" | "transfer" | "claim"; to?: string; from?: string; ts: number; };
const LOCAL_HO_KEY = "royroy-TicketReplied_localHandoff_v1";
const localHandoff = new Map<string, LocalHO>();
let localHOSaveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleLocalHOSave() {
    if (localHOSaveTimer) return;
    localHOSaveTimer = setTimeout(() => {
        localHOSaveTimer = null;
        const out: Record<string, LocalHO> = {};
        for (const [id, v] of localHandoff) if (ChannelStore.getChannel(id)) out[id] = v;
        DataStore.set(LOCAL_HO_KEY, out).catch(() => { /* yoksay */ });
    }, 2000);
}

async function loadLocalHO() {
    try {
        const data: Record<string, LocalHO> | undefined = await DataStore.get(LOCAL_HO_KEY);
        if (!data) return;
        for (const [id, v] of Object.entries(data)) if (v?.type && v.ts) localHandoff.set(id, v);
        bump();
    } catch { /* yok */ }
}

/** Sessiz boşa düşürme/aktarma kaydını kur ya da kaldır; durumu hemen tazeler. */
function setLocalHandoff(channelId: string, ho: LocalHO | null) {
    if (ho) localHandoff.set(channelId, ho);
    else localHandoff.delete(channelId);
    scheduleLocalHOSave();
    bump();
}

const storeMemo = new WeakMap<object, Msg[] | null>();
function storeMessages(channelId: string): Msg[] | null {
    try {
        const bag: any = MessageStore.getMessages(channelId);
        if (!bag || !bag.length) return null;
        // Discord her değişimde yeni bir mesaj listesi nesnesi veriyor: aynı nesneyse tekrar dönüştürme
        if (storeMemo.has(bag)) return storeMemo.get(bag)!;
        const res = storeMessagesRaw(bag);
        storeMemo.set(bag, res);
        return res;
    } catch {
        return null;
    }
}

function storeMessagesRaw(bag: any): Msg[] | null {
    try {
        // Kanal geçmişte bir yere zıplatılmışsa en son mesajlar elimizde değil
        if (bag.hasPresent && !bag.hasPresent()) return null;
        const out: Msg[] = [];
        // MessageLogger silinen mesajları listede tutar: durum hesabına katma
        bag.forEach((m: any) => { if (m?.deleted) return; const n = normalize(m); if (n) out.push(n); });
        return out;
    } catch {
        return null;
    }
}

function getMessages(channelId: string): Msg[] | null {
    const store = storeMessages(channelId);
    const cache = restCache.get(channelId) ?? null;
    // Discord bazen kanala ait depoda SADECE yeni gelen mesajı tutar (ör. müşteri yazınca, kanal
    // açık değilken tek mesaj). O eksik listeyi bizim tam önbelleğimizin önüne geçirirsek ticket
    // kısa süre yanlışlıkla "cevapsız/kırmızı" görünür. Bu yüzden hangi kaynak daha dolgunsa onu kullan.
    if (store && cache) return store.length >= cache.length ? store : cache;
    return store ?? cache ?? null;
}

function enqueue(channelId: string, front = false) {
    if (queued.has(channelId)) return;
    queued.add(channelId);
    front ? queue.unshift(channelId) : queue.push(channelId);
    pump();
}

function pump() {
    while (workers < FETCH_WORKERS && queue.length) {
        workers++;
        worker().finally(() => { workers--; });
    }
}

async function worker() {
    while (queue.length) {
        const id = queue.shift()!;
        queued.delete(id);
        if (storeMessages(id)) continue; // Discord zaten yüklemiş
        const res: any = await RestAPI.get({
            url: `/channels/${id}/messages`,
            query: { limit: FETCH_LIMIT },
            retries: 2,
        }).catch((e: any) => e);
        if (Array.isArray(res?.body)) {
            const list = (res.body as any[]).map(normalize).filter(Boolean) as Msg[];
            restCache.delete(id); // sıra = en son tazelenen sonda (kayıt sınırı için)
            restCache.set(id, list.reverse());
            fresh.add(id);
            bump();
            scheduleCacheSave();
        } else if (res?.status === 429) {
            // Hız sınırı: kanalı sona at, biraz bekle
            enqueue(id);
            await new Promise(r => setTimeout(r, (Number(res.body?.retry_after) || 2) * 1000));
        } else if (res?.status === 403 || res?.status === 404) {
            fresh.add(id);
        }
        await new Promise(r => setTimeout(r, FETCH_GAP_MS));
    }
}

// ---------------------------------------------------------------- durum hesabı

type Kind = "me" | "staff" | "user";
type ButtonBy = "user" | "staff";

/** Ticket'taki bir hareket (mesaj ya da butona basma). */
interface TicketEvent {
    kind: Kind;
    name: string;
    avatar?: string;
    ts: number;
    button?: string; // butona basıldıysa butonun adı ("" = ad bulunamadı)
    closing?: boolean; // kapanış mesajı
    botClose?: boolean; // kapanış botun otomatik mesajından algılandı (staff eli değil)
    preview?: string;  // mesaj metni (kısa)
}

interface Result {
    state: TicketState;
    by?: ButtonBy;            // button durumunda kim bastı
    who?: string;             // önceki cevabı veren staff (tooltip için)
    lastStaff?: string;       // son GERÇEK yetkili adı (bot kapanış mesajından bağımsız; devral gruplaması için)
    lastStaffId?: string;     // aynı yetkilinin kullanıcı kimliği (Devral'da "seste" göstergesi için)
    last?: TicketEvent;       // son hareket (avatar + süre)
    history: TicketEvent[];   // son hareketler, yeniden eskiye
    answered?: boolean;       // herhangi bir staff (sen dahil) en az bir kez yazdı mı
    owner?: "me" | "other";   // ticket kimin: en son yazan staff sen misin, başkası mı
    lastUser?: TicketEvent;   // müşterinin son hareketi (masa paneli önizlemesi)
    waitSince?: number;       // müşteri ne zamandır cevap bekliyor: son yetkili hareketinden SONRAKİ İLK müşteri hareketi
    handoff?: HandoffInfo;    // aktarıldı / boşa bırakıldı ve henüz yeni sahibi yazmadı -> yanıp söner
    mentioned?: boolean;      // bu tickette biri SENİ kişisel olarak etiketledi (<@senin id>)
    mentionTs?: number;       // en son etiketlenme zamanı
    mentionActive?: boolean;  // etiketlendin VE o etiketten sonra henüz sen cevap yazmadın (cevap verince temizlenir)
    closedByBot?: boolean;    // kapanış botun otomatik "yanıt bekleniyor/sonlandırılacak" mesajından algılandı
    closedBotTag?: boolean;   // ticket zaten (insan eliyle) kapanmış, SONRA bot bir mesaj attı: sadece "bot" etiketi; sayaç sıfırlanmaz, Devral'da gerçek-kapanmış sayılır
    claimed?: boolean;        // DC'den ayrılan/başka staff'ın ticketini sen "devral" ile kendine çektin
    claimedFrom?: string;     // devraldıysan kimden aldın (devralınan alt-sekmelerinde gruplama için)
    noClose?: boolean;        // "kapatmayın/kapamayın…" koruma notu var: toplu/otomatik kapatma atlar, satırda rozet gösterilir
}

interface HandoffInfo {
    type: "release" | "transfer";
    by: string;       // yapan yetkili ("Sen" olabilir)
    toMe?: boolean;
    toName?: string;
    ts: number;
}

const HISTORY_SIZE = 5;

/**
 * Durum hesabı önbellekli: masa, sayaçlar ve satırlar aynı ticketi saniyede onlarca kez soruyor
 * (yoğunlukta her mesaj/kanal değişiminde). Mesajlar değişmediyse eski sonucu ver.
 */
const stateMemo = new Map<string, { k: string; t: number; r: Result; }>();
function computeState(channel: Channel): Result {
    const msgs = getMessages(channel.id);
    const lastMsg = msgs?.[msgs.length - 1];
    const k = `${memoEpoch}:${msgs ? msgs.length : -1}:${lastMsg?.id}:${lastMsg?.pending}:${channel.name}`;
    const now = Date.now();
    const c = stateMemo.get(channel.id);
    if (c && c.k === k && now - c.t < 5000) return c.r;
    const r = computeStateRaw(channel, msgs);
    stateMemo.set(channel.id, { k, t: now, r });
    return r;
}

function computeStateRaw(channel: Channel, msgs: Msg[] | null): Result {
    if (!msgs) return { state: "unknown", history: [] };

    const me = UserStore.getCurrentUser()?.id;
    const gid = channel.guild_id!;
    let mine = false;
    let lastStaffName: string | undefined;
    let lastStaffId: string | undefined;
    let lastStaffKind: Kind | undefined;
    let handoff: HandoffInfo | undefined;
    let claimed = false;
    let claimedFrom: string | undefined;
    let mentioned = false;
    let mentionTs = 0;
    let myLastTs = 0; // senin (me) son mesajının zamanı -> etiket cevaplandı mı kontrolü
    const events: TicketEvent[] = [];
    const phrases = closingPhrases();
    const botPhrases = botClosingPhrases();
    const noClosePh = noClosePhrases();
    let noClose = isRenamedTicket(channel) || nameIsNoClose(channel.name); // koruma: ad değiştirilmiş / ad notu / (aşağıda) mesaj notu
    // Sabitlenmiş (kategorisiz/önemli) ticketlerde kapanış tespiti yapma: yanlışlıkla sabitlenen
    // özel mesajlar (bot ya da kullanıcı) "kapandı" sayılmasın.
    const pinned = isPinnedTicket(channel);

    for (const m of msgs) {
        if (!COUNTED_TYPES.has(m.type)) continue;          // sistem mesajları (pin, katılım vb.)
        if (!noClose && !m.bot && (CLOSE_PROTECT_RE.test(m.text) || (noClosePh.length && noClosePh.some(p => m.text.includes(p))))) noClose = true;
        if (me && m.mentions?.includes(me)) { mentioned = true; mentionTs = m.ts; }  // biri seni kişisel etiketledi
        let uid = m.authorId;
        let name = m.authorName;
        let avatar = m.authorAvatar;
        if (m.bot) {
            if (!m.actorId) {
                // Bot'un kendi otomatik mesajı normalde sayılmaz; ama "ticket sonlandırılacak" gibi
                // kapanış/uyarı mesajıysa kapanış hareketi say (embed/kart metninden yakala).
                if (!pinned && botPhrases.length && settings.store.showClosed !== false && m.embedText && botPhrases.some(p => m.embedText!.includes(p))) {
                    events.push({ kind: "staff", name, avatar, ts: m.ts, closing: true, botClose: true, preview: "⏳ " + (m.title ?? "Kapanış uyarısı") });
                }
                continue;
            }
            uid = m.actorId;                                // slash komutu / buton: kullanan kişiye yaz
            name = m.actorName ?? name;
            avatar = m.actorAvatar;
        }
        // Discord arayüzü sunucu takma adını (nick) gösterir; biz de globalName yerine onu kullanalım
        // (ör. global adı "Moon" ama sunucuda "Lemon" olan yetkili "Lemon" görünsün).
        if (uid && uid !== me) {
            const nick = GuildMemberStore.getNick(gid, uid);
            if (nick) name = nick;
        }
        let kind: Kind;
        if (uid === me) {
            kind = "me";
            mine = true;
            name = "Sen";
            myLastTs = m.ts; // en son senin hareketin
        } else if (isStaff(gid, uid)) {
            kind = "staff";
            lastStaffName = name;
            lastStaffId = uid;
        } else {
            kind = "user";
        }
        if (kind !== "user") lastStaffKind = kind;

        // Aktarma / boşa bırakma: ticketin sahibi değişir, yeni sahibi (ya da herhangi bir yetkili) yazana kadar yanıp söner
        if (kind !== "user" && m.handoff) {
            if (m.handoff.type === "release") {
                mine = false;
                lastStaffName = undefined;
                lastStaffId = undefined;
                lastStaffKind = undefined;
                handoff = { type: "release", by: name, ts: m.ts };
                events.push({ kind, name, avatar, ts: m.ts, preview: "↩️ Ticketi boşa bıraktı" });
            } else {
                const toMe = m.handoff.to === me;
                const toName = toMe ? "sana" : (memberName(gid, m.handoff.to) ?? "başka yetkili");
                mine = toMe;
                lastStaffKind = toMe ? "me" : "staff";
                lastStaffName = toMe ? undefined : toName;
                lastStaffId = toMe ? undefined : m.handoff.to;
                handoff = { type: "transfer", by: name, toMe, toName, ts: m.ts };
                events.push({ kind, name, avatar, ts: m.ts, preview: `➡️ ${toMe ? "Sana" : toName} aktardı` });
            }
            continue;
        }
        if (kind !== "user" && !m.bot) handoff = undefined; // yetkili yazdı: aktarma/boşa bırakma işlendi

        const button = m.bot && m.viaButton ? (m.title ?? "") : undefined;
        const prev = events[events.length - 1];
        // Bot bir tıklamaya art arda birkaç mesajla cevap verebilir: tek hareket say, ilk başlığı koru
        if (button !== undefined && prev?.button !== undefined && prev.name === name && m.ts - prev.ts < 15000) {
            prev.ts = m.ts;
            continue;
        }
        const closing = !pinned && kind !== "user" && !m.bot && phrases.length > 0 && phrases.some(p => m.text.includes(p));
        events.push({ kind, name, avatar, ts: m.ts, button, closing: closing || undefined, preview: m.bot ? undefined : m.preview });
    }

    let last = events[events.length - 1];
    // Sessiz & yerel handoff: mesaj gönderilmeden yapılan boşa düşürme/aktarma (yalnız senin panelin).
    // Sonradan gerçek bir hareket olduysa geçersiz sayılır ve temizlenir.
    const localHO = localHandoff.get(channel.id);
    if (localHO?.type === "claim") {
        // DEVRAL: DC'den ayrılan/başka staff'ın ticketini sen kendine çektin. Claim'den SONRA bir
        // yetkili (sen ya da başka staff) GERÇEKTEN yazana kadar ticket senindir; yazılınca claim çözülür.
        const staffAfter = events.some(e => (e.kind === "me" || e.kind === "staff") && !e.botClose && e.ts > localHO.ts);
        if (!staffAfter) {
            mine = true;
            lastStaffKind = "me";
            lastStaffName = undefined;
            lastStaffId = undefined;
            myLastTs = Math.max(myLastTs, localHO.ts);
            claimed = true;
            // Kimden devralındığı: claim'de kaydedildiyse onu kullan; yoksa (eski devralmalar)
            // kanal geçmişinden türet = devralmadan önceki son yetkili (sen değil).
            claimedFrom = localHO.from;
            if (!claimedFrom) {
                for (let i = events.length - 1; i >= 0; i--) {
                    if (events[i].kind === "staff" && !events[i].botClose) { claimedFrom = events[i].name; break; }
                }
            }
        } else {
            localHandoff.delete(channel.id);
            scheduleLocalHOSave();
        }
    } else if (localHO && (!last || localHO.ts >= last.ts)) {
        if (localHO.type === "release") {
            mine = false; lastStaffName = undefined; lastStaffId = undefined; lastStaffKind = undefined;
            handoff = { type: "release", by: "Sen", ts: localHO.ts };
        } else {
            mine = false;
            lastStaffKind = "staff";
            lastStaffName = (localHO.to && memberName(gid, localHO.to)) || "başka yetkili";
            lastStaffId = localHO.to;
            handoff = { type: "transfer", by: "Sen", toMe: false, toName: lastStaffName, ts: localHO.ts };
        }
    } else if (localHO) {
        localHandoff.delete(channel.id);
        scheduleLocalHOSave();
    }
    // Bot'un otomatik kapanış/uyarı mesajı, ZATEN (insan eliyle) kapanış mesajı atılmış bir tickette
    // sayacı SIFIRLAMASIN: sayaç gerçek kapanışta kalsın, satıra yalnızca "bot" etiketi düşsün.
    // (Yetkili cevap verip müşteri susunca atılan bot uyarısında ise last=bot kalır, sayaç normalde sıfırlanır.)
    let closedBotTag = false;
    if (last?.botClose) {
        let lastReal: TicketEvent | undefined;
        for (let i = events.length - 1; i >= 0; i--) { if (!events[i].botClose) { lastReal = events[i]; break; } }
        if (lastReal?.closing) { closedBotTag = true; last = lastReal; }
    }
    const history = events.slice(-HISTORY_SIZE).reverse();
    const answered = mine || !!lastStaffName;
    let lastUser: TicketEvent | undefined;
    let lastRealUser: TicketEvent | undefined; // müşterinin GERÇEK yazılı mesajı (buton kartı değil)
    let lastStaffReplyTs = 0;                  // son yetkili/senin gerçek cevabının zamanı (bot-kapanış hariç)
    for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i];
        if (!lastUser && e.kind === "user") lastUser = e;
        if (!lastRealUser && e.kind === "user" && e.button === undefined) lastRealUser = e;
        if (!lastStaffReplyTs && (e.kind === "me" || e.kind === "staff") && !e.botClose) lastStaffReplyTs = e.ts;
        if (lastUser && lastRealUser && lastStaffReplyTs) break;
    }
    // Müşteri üst üste yazsa da bekleme sıfırlanmasın: sondaki kesintisiz müşteri hareketlerinin ilki
    let waitSince: number | undefined;
    for (let i = events.length - 1; i >= 0; i--) {
        if (events[i].botClose) continue;
        if (events[i].kind !== "user") break;
        waitSince = events[i].ts;
    }
    const owner: Result["owner"] = lastStaffKind === "me" ? "me" : lastStaffKind === "staff" ? "other" : undefined;
    // Etiket "aktif": seni etiketlediler ve o etiketten SONRA sen henüz cevap yazmadın. Cevap verince temizlenir.
    const mentionActive = mentioned && mentionTs > myLastTs;
    const base = { last, history, answered, lastUser, waitSince, owner, handoff, mentioned, mentionTs, mentionActive, claimed, claimedFrom, lastStaff: lastStaffName, lastStaffId, noClose };

    // Kapanış mesajı en son hareketse (müşteri sonradan yazmadıysa) ticket kapatılmaya hazır
    if (last?.closing && settings.store.showClosed !== false) {
        return { ...base, state: "closed", who: last.name, closedByBot: !!last.botClose, closedBotTag };
    }

    // Müşteri GERÇEK bir mesaj yazmış (buton kartı değil) ve sonrasında yetkili cevaplamamışsa, araya bot
    // "buton kartı" girip en son hareket gibi görünse bile ticket CEVAP BEKLİYORdur (turuncu, button değil).
    // (cico örneği: önce butona bastı, sonra "sa" yazdı -> mor/button değil turuncu/awaiting olmalı.)
    if (last?.button !== undefined && last.kind === "user"
        && lastRealUser && lastRealUser.ts >= lastStaffReplyTs) {
        return { ...base, last: lastRealUser, state: "awaiting", who: owner === "me" ? "sen" : lastStaffName };
    }

    if (last?.button !== undefined && settings.store.showButton !== false) {
        return { ...base, state: "button", by: last.kind === "user" ? "user" : "staff" };
    }

    if (!answered) return { ...base, state: "none" };
    // Müşteri yazdı: en son kim cevap verdiyse ticket onun (sen -> turuncu, başka staff -> sarı)
    if (last?.kind === "user") return { ...base, state: "awaiting", who: owner === "me" ? "sen" : lastStaffName };
    if (mine) return { ...base, state: "mine" };
    return { ...base, state: "staff", who: lastStaffName };
}

// ---------------------------------------------------------------- arayüz

const STATE_LABEL: Record<Exclude<TicketState, "unknown">, string> = {
    none: "Hiç cevap verilmedi",
    mine: "Sen cevap verdin",
    staff: "Başka staff cevap verdi (sen yazmadın)",
    awaiting: "Müşteri yazdı, cevap bekliyor",
    button: "Butona basıldı",
    closed: "Kapanış mesajı atıldı, ticket kapatılabilir",
};

function stateLabel(r: Result) {
    const h = r.handoff;
    const base = stateLabelBase(r);
    if (h?.type === "release") return `${h.by === "Sen" ? "Sen" : h.by} boşa bıraktı — sahipsiz · ${base}`;
    if (h?.type === "transfer") return `${h.by === "Sen" ? "Sen" : h.by} ${h.toMe ? "sana" : h.toName + "'a"} aktardı · ${base}`;
    return base;
}

function stateLabelBase(r: Result) {
    if (r.state === "button") return r.by === "user" ? "Müşteri butona bastı" : "Yetkili butona bastı";
    if (r.state === "closed") return r.closedByBot
        ? "🤖 Bot otomatik kapanış/uyarı mesajı attı, ticket kapatılabilir"
        : `Kapanış mesajı atıldı (${r.who ?? "?"}), ticket kapatılabilir`;
    if (r.state === "staff" && r.who) return `${r.who} cevap verdi (sen yazmadın)`;
    if (r.state === "awaiting") return r.owner === "me"
        ? "Senin ticketinde müşteri yazdı, cevap bekliyor"
        : `${r.who ?? "Başka staff"}'ın ticketinde müşteri yazdı`;
    return STATE_LABEL[r.state as Exclude<TicketState, "unknown">] ?? "";
}

function ago(ts: number, now = Date.now()) {
    const min = Math.max(0, Math.floor((now - ts) / 60000));
    if (min < 1) return "şimdi";
    if (min < 60) return `${min}dk`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h}sa`;
    return `${Math.floor(h / 24)}g`;
}

/** Bekleme süresi uyarı eşiğini geçti mi? (sadece cevap gereken durumlarda) */
function isUrgent(r: Result) {
    // Başka staff'ın ticketinde bekleyen müşteri senin sorumluluğun değil: yanıp sönmesin
    const needsReply = r.state === "none" || (r.state === "awaiting" && r.owner !== "other") || (r.state === "button" && r.by === "user");
    if (!needsReply || !r.last) return false;
    const limit = Math.max(1, Number(settings.store.waitWarnMinutes) || 30);
    return Date.now() - r.last.ts > limit * 60000;
}

type WaitLevel = 0 | 1 | 2; // 1 = 30 dk - 1 saat, 2 = 1 saat üzeri

/** Müşteri cevap bekliyorsa ne kadar süredir beklediğine göre kademe (Devral filtresi ve efektleri) */
function waitLevel(r: Result, now = Date.now()): WaitLevel {
    if (!r.waitSince || !(r.state === "awaiting" || (r.state === "button" && r.by === "user"))) return 0;
    const min = (now - r.waitSince) / 60000;
    return min >= 60 ? 2 : min >= 30 ? 1 : 0;
}

/** "45dk", "1sa 20dk", "2g 3sa" */
function waitText(ts: number, now = Date.now()) {
    const min = Math.max(0, Math.floor((now - ts) / 60000));
    const h = Math.floor(min / 60), d = Math.floor(h / 24);
    if (d) return `${d}g${h % 24 ? ` ${h % 24}sa` : ""}`;
    if (h) return `${h}sa${min % 60 ? ` ${min % 60}dk` : ""}`;
    return `${min}dk`;
}

function eventText(e: TicketEvent) {
    const who = e.kind === "user" ? `${e.name} (müşteri)` : e.kind === "staff" ? `${e.name} (yetkili)` : "Sen";
    if (e.button !== undefined) return `${who} butona bastı${e.button ? `: ${e.button}` : ""}`;
    if (e.closing) return `${who} kapanış mesajı attı`;
    return `${who} yazdı`;
}

function Icon({ state, by }: { state: TicketState; by?: ButtonBy; }) {
    if (state === "button") {
        // K = kullanıcı bastı, Y = yetkili bastı
        return <span className="vc-ticket-replied-letter" aria-hidden="true">{by === "user" ? "K" : "Y"}</span>;
    }
    const d = state === "closed"
        ? "M7 10V8a5 5 0 0 1 10 0v2h1v10H6V10Zm2 0h6V8a3 3 0 0 0-6 0Z" // kilit
        : state === "none"
        ? "M11 7h2v7h-2zM11 16h2v2h-2z"                     // !
        : state === "awaiting"
            ? "M12 7a1 1 0 0 1 1 1v3.6l2.7 1.6-1 1.7L11 13V8a1 1 0 0 1 1-1Z" // saat
            : state === "staff"
                ? "M12 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 7c0-3 2.7-5 6-5s6 2 6 5Z" // kişi
                : "M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L20.7 7.8 19.3 6.4 9.5 16.2Z";  // tik
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d={d} />
        </svg>
    );
}

/** Satırın üzerine gelince açılan kart (body'ye portal; kanal listesi taşmayı kesmesin diye). */
function HoverCard({ r, rect, channelName }: { r: Result; rect: DOMRect; channelName: string; }) {
    const now = Date.now();
    const top = Math.min(rect.top, window.innerHeight - 40 - 34 * (r.history.length + 2));
    return ReactDOM.createPortal(
        <div
            className="vc-ticket-card"
            data-state={r.state}
            data-by={r.by}
            data-owner={r.owner}
            style={{ top: Math.max(8, top), left: rect.right + 10 }}
        >
            <div className="vc-ticket-card-title">#{channelName}</div>
            <div className="vc-ticket-card-state">
                <span className="vc-ticket-card-dot" />
                {stateLabel(r)}
                {r.last && <span className={"vc-ticket-card-ago" + (isUrgent(r) ? " vc-ticket-urgent" : "")}> · {ago(r.last.ts, now)}</span>}
            </div>
            {r.history.length > 0 && (
                <div className="vc-ticket-card-list">
                    {r.history.map((e, i) => (
                        <div key={i} className="vc-ticket-card-row" data-kind={e.kind}>
                            {e.avatar ? <img src={e.avatar} alt="" /> : <span className="vc-ticket-card-noav" />}
                            <span className="vc-ticket-card-text">{eventText(e)}</span>
                            <span className="vc-ticket-card-time">{ago(e.ts, now)}</span>
                        </div>
                    ))}
                </div>
            )}
        </div>,
        document.body
    );
}

function TicketMarker({ channel }: { channel: Channel; }) {
    const rev = useRevision();
    const selected = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId() === channel.id);
    const s = settings.use([
        "prefix", "requireNumber", "staffRoles", "usePermissionStaff",
        "showIcon", "showNone", "effectStyle", "showAvatar", "showTime", "showCard", "waitWarnMinutes",
        "highlightColor", "attentionColor", "noneColor", "staffColor", "buttonColor", "buttonStaffColor", "showButton",
        "closedColor", "showClosed", "closingPhrases", "botClosingPhrases", "attentionOtherColor",
    ]);

    const isTicket = isTicketChannel(channel);

    const json = useStateFromStores(
        [MessageStore, GuildMemberStore, GuildRoleStore, UserStore],
        () => isTicketChannel(channel) ? JSON.stringify(computeState(channel)) : "",
        [rev, channel.id, channel.name, s.prefix, s.requireNumber, s.staffRoles, s.usePermissionStaff, s.showButton, s.showClosed, s.closingPhrases, s.botClosingPhrases]
    );
    const r: Result | null = json ? JSON.parse(json) : null;
    const state = r?.state;

    const ref = useRef<HTMLSpanElement>(null);
    const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);

    useEffect(() => {
        // Görünen satırlar öne: hiç bilgi yoksa ya da diskteki eski bilgiyse hemen tazele
        if (isTicket && (state === "unknown" || (!fresh.has(channel.id) && !storeMessages(channel.id)))) enqueue(channel.id, true);
    }, [channel.id, isTicket, state]);

    useEffect(() => {
        applyTicketTheme();
    }, [s.highlightColor, s.attentionColor, s.noneColor, s.staffColor, s.buttonColor, s.buttonStaffColor, s.closedColor, s.attentionOtherColor, s.effectStyle]);

    // Bilgi kartı: sadece ikonda değil, satırın tamamında
    const visible = !!r && state !== "unknown" && !(state === "none" && s.showNone === false);
    useEffect(() => {
        if (!visible || s.showCard === false) return;
        const row = ref.current?.closest('[class*="containerDefault"]') as HTMLElement | null;
        if (!row) return;
        const enter = () => setHoverRect(row.getBoundingClientRect());
        const leave = () => setHoverRect(null);
        row.addEventListener("mouseenter", enter);
        row.addEventListener("mouseleave", leave);
        return () => {
            row.removeEventListener("mouseenter", enter);
            row.removeEventListener("mouseleave", leave);
            setHoverRect(null);
        };
    }, [visible, s.showCard, s.showIcon]);

    if (!isTicket || !r || !visible) return null;

    const by = r.by;
    const label = stateLabel(r);
    const urgent = isUrgent(r);
    const card = hoverRect && s.showCard !== false
        ? <HoverCard r={r} rect={hoverRect} channelName={channel.name} />
        : null;

    if (!s.showIcon) {
        return (
            <span ref={ref} className="vc-ticket-replied-marker vc-ticket-replied-marker--hidden" data-state={state} data-by={by} data-owner={r.owner} data-answered={r.answered ? "1" : "0"} data-desk={inDesk(r) ? "1" : "0"} data-handoff={r.handoff?.type} data-pinned={isPinnedTicket(channel) ? "1" : "0"} data-selected={selected ? "1" : "0"}>
                {card}
            </span>
        );
    }

    const avatar = s.showAvatar !== false ? r.last?.avatar : undefined;
    const time = s.showTime !== false && r.last ? ago(r.last.ts) : null;

    return (
        <span
            ref={ref}
            className={"vc-ticket-replied-marker" + (avatar ? " vc-ticket-replied-marker--avatar" : "") + (urgent ? " vc-ticket-urgent" : "")}
            data-state={state}
            data-by={by}
            data-owner={r.owner}
            data-answered={r.answered ? "1" : "0"}
            data-desk={inDesk(r) ? "1" : "0"}
            data-handoff={r.handoff?.type}
            data-pinned={isPinnedTicket(channel) ? "1" : "0"}
            data-selected={selected ? "1" : "0"}
            data-closedbot={r.closedByBot ? "1" : "0"}
            aria-label={label}
        >
            {isPinnedTicket(channel) && <span className="vc-ticket-pin" title="Kategorisiz (sabit/önemli) ticket">📌</span>}
            {state === "closed" && (r.closedByBot || r.closedBotTag) && <span className="vc-ticket-botclose" title={r.closedBotTag ? "Ticket kapandıktan sonra bot bir mesaj attı (sayaç kapanışta kalır)" : "Kapanışı bot otomatik attı (yetkili eli değil)"}>bot</span>}
            {r.noClose && <span className="vc-ticket-noclose" title="Korumalı: adı değiştirilmiş ya da 'kapatmayın' notu var — toplu/otomatik kapatma bu tickete dokunmaz">🛡️</span>}
            {time && <span className="vc-ticket-time">{time}</span>}
            {avatar
                ? (
                    <span className="vc-ticket-avatar">
                        <img src={avatar} alt="" />
                        {state === "button" && <span className="vc-ticket-badge">{by === "user" ? "K" : "Y"}</span>}
                        {state === "closed" && <span className="vc-ticket-badge">✓</span>}
                    </span>
                )
                : <span className="vc-ticket-icon"><Icon state={state!} by={by} /></span>}
            {card}
        </span>
    );
}

// ---------------------------------------------------------------- sayaç

const COUNTER_ORDER: { key: string; label: string; }[] = [
    { key: "none", label: "cevapsız" },
    { key: "awaiting", label: "senin ticketinde müşteri bekliyor" },
    { key: "awaiting-other", label: "başka staff'ın ticketinde müşteri bekliyor" },
    { key: "button-user", label: "müşteri butona bastı" },
    { key: "button-staff", label: "yetkili butona bastı" },
    { key: "staff", label: "başka staff" },
    { key: "mine", label: "senin" },
    { key: "closed", label: "kapanış mesajı atıldı" },
];

function countKey(r: Result) {
    if (r.state === "button") return `button-${r.by}`;
    if (r.state === "awaiting") return r.owner === "other" ? "awaiting-other" : "awaiting";
    return r.state;
}

function renderCounter(host: Element, counts: Record<string, number>) {
    let el = host.querySelector(":scope > .vc-ticket-counter") as HTMLElement | null;
    const parts = COUNTER_ORDER.filter(o => counts[o.key]);
    if (!parts.length) { el?.remove(); return; }
    if (!el) {
        el = document.createElement("span");
        el.className = "vc-ticket-counter";
        el.dataset.where = "category";
        host.appendChild(el);
    }
    const sig = parts.map(o => o.key + counts[o.key]).join();
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.title = parts.map(o => `${counts[o.key]} ${o.label}`).join(" · ");
    el.replaceChildren(...parts.map(o => {
        const pill = document.createElement("span");
        pill.className = "vc-ticket-counter-pill";
        pill.dataset.k = o.key;
        pill.textContent = String(counts[o.key]);
        return pill;
    }));
}

let counterTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleCounters() {
    counterTimer ??= setTimeout(() => {
        counterTimer = null;
        updateCounters();
    }, 400);
}

let lastDeskState = "";

function updateCounters() {
    const showCounter = settings.store.showCounter !== false;
    if (!showCounter) document.querySelectorAll(".vc-ticket-counter").forEach(e => e.remove());
    try {
        const guildId = SelectedGuildStore.getGuildId();
        // Başka sunucuya geçince eski sayaçları / düğmeleri temizle
        document.querySelectorAll(".vc-ticket-counter, .vc-ticket-desk-toggle, .vc-ticket-sort").forEach(e => {
            if ((e as HTMLElement).dataset.guild !== guildId) e.remove();
        });
        // Sunucu değişince masa sınıfı ve panel güncellensin
        const deskState = `${guildId}:${deskActive(guildId)}:${settings.store.deskHidePinned !== false}:${settings.store.deskOnlyMine !== false}`;
        if (deskState !== lastDeskState) {
            lastDeskState = deskState;
            applyDesk();
        }
        if (deskActive(guildId)) placeVoiceBox();
        updateDeskCompact(guildId);
        if (!guildId || !isGuildEnabled(guildId)) return;

        const answeredCats = new Set<string>();
        const desk = deskActive(guildId);
        const hidePinned = desk && settings.store.deskHidePinned !== false;
        const perCat = new Map<string, Record<string, number>>();
        const data: any = GuildChannelStore.getChannels(guildId);
        for (const entry of data?.SELECTABLE ?? []) {
            const ch = entry?.channel as Channel | undefined;
            if (!isTicketChannel(ch)) continue;
            if (hidePinned && isPinnedTicket(ch)) continue; // masada gizli olan sabit ticketleri sayma
            const r = computeState(ch);
            if (r.state === "unknown") continue;
            if (desk && !inDesk(r)) continue; // masada solda sadece senin ticketlerin sayılır; cevapsızlar sağ panelde
            const k = countKey(r);
            if (inDesk(r) && ch.parent_id) answeredCats.add(ch.parent_id);
            if (ch.parent_id) {
                let c = perCat.get(ch.parent_id);
                if (!c) perCat.set(ch.parent_id, c = {});
                c[k] = (c[k] ?? 0) + 1;
            }
        }

        markDeskCategories(guildId, answeredCats);

        const header = document.querySelector('nav header [class*="guildBadgeAndName"]');
        if (header) {
            renderDeskToggle(header, guildId);
        }
        for (const [catId, counts] of perCat) {
            const host = document.querySelector(`[data-list-item-id="channels___${catId}"]`);
            if (!host) continue;
            renderSortBar(host, guildId);
            if (showCounter) {
                renderCounter(host, counts);
                const el = host.querySelector(":scope > .vc-ticket-counter") as HTMLElement | null;
                if (el) el.dataset.guild = guildId;
            }
        }
    } catch {
        // sayaç kozmetik: hata olursa sessiz geç
    }
}

// ---------------------------------------------------------------- ticket masası


function deskActive(guildId = SelectedGuildStore.getGuildId()) {
    return settings.store.deskMode === true && isGuildEnabled(guildId);
}

/** Sunucu başlığındaki "Masa" düğmesi. Başlığa tıklama Discord menüsünü açmasın diye olay burada durdurulur. */
function renderDeskToggle(header: Element, guildId: string) {
    let btn = header.querySelector(":scope > .vc-ticket-desk-toggle") as HTMLElement | null;
    if (!btn) {
        btn = document.createElement("span");
        btn.className = "vc-ticket-desk-toggle";
        btn.setAttribute("role", "button");
        btn.textContent = "Masa";
        const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
        btn.addEventListener("mousedown", stop);
        btn.addEventListener("pointerdown", stop);
        const born = Date.now();
        btn.addEventListener("click", e => {
            stop(e);
            // Düğme yeni belirdiyse (Discord açılırken başlık kayar) yanlışlıkla gelen tıklamayı yoksay
            if (Date.now() - born < 1500) return;
            settings.store.deskMode = !settings.store.deskMode;
            applyDesk();
        });
        header.appendChild(btn);
    }
    btn.dataset.guild = guildId;
    const on = settings.store.deskMode === true;
    btn.dataset.on = on ? "1" : "0";
    btn.title = on ? "Ticket masası açık — kapatmak için tıkla" : "Ticket masası: cevaplananlar solda, cevapsızlar sağda";
}

/** Masa açıksa: html sınıfı + boş kategorileri işaretle + sağ paneli göster. */
function applyDesk() {
    const guildId = SelectedGuildStore.getGuildId();
    const on = deskActive(guildId);
    const root = document.documentElement;
    if (on) root.dataset.vcTicketDesk = "1"; else delete root.dataset.vcTicketDesk;
    if (on && settings.store.deskHidePinned !== false) root.dataset.vcTicketDeskHidePinned = "1"; else delete root.dataset.vcTicketDeskHidePinned;
    root.style.setProperty("--vc-ticket-desk-width", `${Math.round(Number(settings.store.deskPanelWidth) || 320)}px`);
    document.querySelectorAll(".vc-ticket-desk-toggle").forEach(b => {
        (b as HTMLElement).dataset.on = settings.store.deskMode === true ? "1" : "0";
    });
    if (on) { mountPanel(); placeVoiceBox(); } else { unmountPanel(); removeVoiceBox(); }
    updateDeskCompact(guildId);
    bump();
}

/** Kategoride en az bir cevaplanmış ticket varsa kategori başlığı görünsün. */
/** Masada solda görünecek mi: staff baktıysa ve (ayar açıksa) son yazan staff sensen */
function inDesk(r: Result) {
    if (!r.answered) return false;
    return settings.store.deskOnlyMine === false || r.owner === "me";
}

function markDeskCategories(guildId: string, answeredCats: Set<string>) {
    document.querySelectorAll("[data-vc-desk-cat]").forEach(e => {
        const id = (e as HTMLElement).dataset.listItemId?.replace("channels___", "");
        if (!id || !answeredCats.has(id)) e.removeAttribute("data-vc-desk-cat");
    });
    if (!deskActive(guildId)) return;
    for (const id of answeredCats) {
        document.querySelector(`[data-list-item-id="channels___${id}"]`)?.setAttribute("data-vc-desk-cat", "1");
    }
}

interface DeskItem {
    channel: Channel;
    r: Result;
    since: number; // müşteri ne zamandır bekliyor
    tagged?: boolean; // bana ait olmayan ama beni etiketleyen ticket
}

function snowflakeTime(id: string) {
    try { return Number((BigInt(id) >> 22n) + 1420070400000n); } catch { return 0; }
}

// ---------------------------------------------------------------- sidebar sıralama
// Sol kanal listesinde ticket kategorisindeki kanalları numaraya ya da son cevaba göre sırala.
// GuildChannelStore.getChannels sarılır (regex patch değil -> Discord güncellemelerinde daha az kırılgan,
// stop()'ta geri alınır). Not: Discord listeyi sunucu sırasına göre yeniden dizerse bu etkisiz kalabilir.
type SortMode = "number" | "reply-new" | "reply-old";
function sidebarSortMode(): SortMode {
    const v = settings.store.sidebarSort;
    return v === "reply-new" || v === "reply-old" ? v : "number";
}
function ticketNumber(name: string): number {
    const m = /(\d{2,})/.exec(name || "");
    return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
}
function chLastTs(ch: Channel): number {
    const id = (ch as any).lastMessageId;
    return (id && snowflakeTime(id)) || snowflakeTime(ch.id) || 0;
}
function ticketSortCmp(a: Channel, b: Channel, mode: SortMode): number {
    if (mode === "number") return ticketNumber(a.name) - ticketNumber(b.name);
    const ta = chLastTs(a), tb = chLastTs(b);
    return mode === "reply-new" ? tb - ta : ta - tb;
}

let origGetChannels: ((guildId: string, ...a: any[]) => any) | null = null;
let sortMemoKey = "";
let sortMemoVal: any = null;
function sortedChannels(guildId: string, res: any) {
    if (!res || !Array.isArray(res.SELECTABLE)) return res;
    const mode = sidebarSortMode();
    const key = `${guildId}:${mode}:${memoEpoch}`;
    if (key === sortMemoKey && sortMemoVal) return sortMemoVal;
    const orig = res.SELECTABLE as any[];
    const buckets = new Map<string, any[]>();
    const order: string[] = [];
    for (const e of orig) {
        const pid = e?.channel?.parent_id ?? "_root_";
        let arr = buckets.get(pid);
        if (!arr) { buckets.set(pid, arr = []); order.push(pid); }
        arr.push(e);
    }
    let changed = false;
    for (const pid of order) {
        const arr = buckets.get(pid)!;
        // sadece tamamı ticket olan grupları (yani ticket kategorilerini) sırala
        if (arr.length > 1 && arr.every(e => isTicketChannel(e?.channel))) {
            arr.sort((x, y) => ticketSortCmp(x.channel, y.channel, mode));
            changed = true;
        }
    }
    if (!changed) { sortMemoKey = key; sortMemoVal = res; return res; }
    const SELECTABLE = order.flatMap(pid => buckets.get(pid)!);
    const out = { ...res, SELECTABLE };
    sortMemoKey = key; sortMemoVal = out;
    return out;
}
function installSort() {
    if (origGetChannels) return;
    const store: any = GuildChannelStore;
    if (typeof store.getChannels !== "function") return;
    origGetChannels = store.getChannels.bind(store);
    store.getChannels = (guildId: string, ...rest: any[]) => {
        const res = origGetChannels!(guildId, ...rest);
        try {
            if (guildId && isGuildEnabled(guildId)) return sortedChannels(guildId, res);
        } catch { /* yoksay */ }
        return res;
    };
}
function uninstallSort() {
    if (!origGetChannels) return;
    (GuildChannelStore as any).getChannels = origGetChannels;
    origGetChannels = null;
    sortMemoKey = ""; sortMemoVal = null;
}
function refreshSidebarSort() {
    sortMemoKey = ""; sortMemoVal = null;
    bump();
    try { (GuildChannelStore as any).emitChange?.(); } catch { /* yoksay */ }
    scheduleCounters();
}

const SORT_BTNS: { k: SortMode; label: string; title: string; }[] = [
    { k: "number", label: "No", title: "Numaraya göre (küçük → büyük)" },
    { k: "reply-new", label: "Yeni", title: "Son cevaba göre: en yeni önce" },
    { k: "reply-old", label: "Eski", title: "Son cevaba göre: en eski önce" },
];
function renderSortBar(host: Element, guildId: string) {
    let el = host.querySelector(":scope > .vc-ticket-sort") as HTMLElement | null;
    if (settings.store.sidebarSortBar === false) { el?.remove(); return; }
    const mode = sidebarSortMode();
    if (!el) {
        el = document.createElement("div");
        el.className = "vc-ticket-sort";
        // başlığa tıklayınca kategori kapanmasın
        el.addEventListener("mousedown", e => e.stopPropagation());
        el.addEventListener("click", e => e.stopPropagation());
        host.appendChild(el);
    }
    el.dataset.guild = guildId;
    if (el.dataset.sig === mode) return;
    el.dataset.sig = mode;
    el.replaceChildren(...SORT_BTNS.map(b => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "vc-ticket-sort-btn";
        btn.dataset.on = mode === b.k ? "1" : "0";
        btn.textContent = b.label;
        btn.title = b.title;
        btn.addEventListener("click", ev => {
            ev.stopPropagation(); ev.preventDefault();
            if (settings.store.sidebarSort === b.k) return;
            settings.store.sidebarSort = b.k;
            refreshSidebarSort();
        });
        return btn;
    }));
}

function collectUnanswered(guildId: string) {
    const items: DeskItem[] = [];
    let loading = 0;
    const data: any = GuildChannelStore.getChannels(guildId);
    for (const entry of data?.SELECTABLE ?? []) {
        const ch = entry?.channel as Channel | undefined;
        if (!isTicketChannel(ch)) continue;
        if (settings.store.deskHidePinned !== false && isPinnedTicket(ch)) continue; // sabit/önemli: üst yetkililerde
        const r = computeState(ch);
        if (r.state === "unknown") { loading++; continue; }
        // Bana ait olmayan ama beni kişisel etiketleyen ticket de cevapsıza gelsin ("etiketlendin")
        const tagged = !!(r.mentionActive && !inDesk(r));
        // Cevapsız = henüz hiçbir yetkili cevap vermemiş. Yetkili cevap verince sağdan düşer.
        // (Beni etiketleyen, bana ait olmayan ticket "etiketlendin" olarak yine gelir.)
        if (r.answered && !tagged) continue;
        // Cevapsız ticket: bekleme, kanalın açılışından (ya da ilk hareketten) sayılır
        const first = r.history.length ? r.history[r.history.length - 1].ts : 0;
        const since = r.handoff?.type === "release" ? r.handoff.ts : Math.min(snowflakeTime(ch.id) || Infinity, first || Infinity);
        items.push({ channel: ch, r, since: Number.isFinite(since) ? since : Date.now(), tagged });
    }
    // Etiketlendiğin ticketler en üstte, sonra kategorisiz (sabit) ticketler, sonra en uzun bekleyen
    items.sort((a, b) =>
        (+!a.tagged - +!b.tagged)
        || (+!isPinnedTicket(a.channel) - +!isPinnedTicket(b.channel))
        || a.since - b.since);
    return { items, loading };
}

/** Tüm ticketler, yeniden eskiye (ticket no sırası, en yeni en üstte). */
function collectAll(guildId: string) {
    const items: DeskItem[] = [];
    let loading = 0;
    const data: any = GuildChannelStore.getChannels(guildId);
    for (const entry of data?.SELECTABLE ?? []) {
        const ch = entry?.channel as Channel | undefined;
        if (!isTicketChannel(ch)) continue;
        const r = computeState(ch);
        if (r.state === "unknown") loading++;
        const since = r.last?.ts || snowflakeTime(ch.id) || Date.now();
        items.push({ channel: ch, r, since, tagged: !!(r.mentionActive && !inDesk(r)) });
    }
    items.sort((a, b) => snowflakeTime(b.channel.id) - snowflakeTime(a.channel.id)); // yeni -> eski
    return { items, loading };
}

// ---- masa: etiket araması (hangi ticketlerde hangi yetkili etiketlendi)

function memberName(guildId: string, userId: string) {
    const u: any = UserStore.getUser(userId);
    const name = GuildMemberStore.getNick(guildId, userId) || u?.globalName || u?.username;
    if (!name) requestMember(guildId, userId);
    return name as string | undefined;
}

/** Aramada "[TS] Vexo" ile "vexo" eşleşsin: köşeli ön ekleri ve süsleri at */
function searchable(t: string) {
    return simplify(t).replace(/\[[^\]]*\]/g, " ").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
}

interface TagHit {
    channel: Channel;
    r: Result;
    ts: number;          // en son etiketlenme zamanı
    tagged: string;      // etiketlenen (kişi ya da @rol)
    taggedAvatar?: string;
    by: string;          // etiketleyen
    count: number;       // bu ticketteki eşleşen etiket sayısı
}

function tagHits(guildId: string, query: string) {
    const q = searchable(query);
    const num = /^\d+$/.test(query.trim()) ? query.trim() : null;
    const hits: TagHit[] = [];
    if (!q && !num) return hits;
    const data: any = GuildChannelStore.getChannels(guildId);
    const nameCache = new Map<string, string>();
    const nameOf = (id: string) => {
        if (!nameCache.has(id)) nameCache.set(id, memberName(guildId, id) ?? "");
        return nameCache.get(id)!;
    };
    for (const entry of data?.SELECTABLE ?? []) {
        const ch = entry?.channel as Channel | undefined;
        if (!isTicketChannel(ch)) continue;
        const msgs = getMessages(ch.id);
        if (!msgs) continue;
        let hit: TagHit | null = null;
        for (const m of msgs) {
            if (!m.mentions && !m.mentionRoles) continue;
            for (const uid of m.mentions ?? []) {
                const name = nameOf(uid);
                if (!name || (q && !searchable(name).includes(q)) || (num && !ch.name.includes(num))) continue;
                const u: any = UserStore.getUser(uid);
                if (!hit) hit = { channel: ch, r: computeState(ch), ts: 0, tagged: "", by: "", count: 0 };
                hit.count++;
                if (m.ts >= hit.ts) Object.assign(hit, { ts: m.ts, tagged: name, taggedAvatar: u?.getAvatarURL?.(guildId, 32), by: m.actorName ?? m.authorName });
            }
            for (const rid of m.mentionRoles ?? []) {
                const role = (GuildRoleStore as any).getRole?.(guildId, rid);
                if (!role?.name || (q && !searchable(role.name).includes(q)) || (num && !ch.name.includes(num))) continue;
                if (!hit) hit = { channel: ch, r: computeState(ch), ts: 0, tagged: "", by: "", count: 0 };
                hit.count++;
                if (m.ts >= hit.ts) Object.assign(hit, { ts: m.ts, tagged: "@" + role.name, taggedAvatar: undefined, by: m.actorName ?? m.authorName });
            }
        }
        if (hit) hits.push(hit);
    }
    hits.sort((a, b) => b.ts - a.ts);
    return hits;
}

/** Arama kutusu boşken öneri: ticketlerde en çok etiketlenen yetkililer */
function topTaggedStaff(guildId: string) {
    const per = new Map<string, Set<string>>();
    const data: any = GuildChannelStore.getChannels(guildId);
    for (const entry of data?.SELECTABLE ?? []) {
        const ch = entry?.channel as Channel | undefined;
        if (!isTicketChannel(ch)) continue;
        for (const m of getMessages(ch.id) ?? []) {
            for (const uid of m.mentions ?? []) {
                if (!isStaff(guildId, uid)) continue;
                let set = per.get(uid);
                if (!set) per.set(uid, set = new Set());
                set.add(ch.id);
            }
        }
    }
    return [...per.entries()]
        .map(([id, set]) => ({ id, name: memberName(guildId, id) ?? "", tickets: set.size }))
        .filter(x => x.name)
        .sort((a, b) => b.tickets - a.tickets)
        .slice(0, 10);
}

/** "22585", "#22585", "ticket-22585" gibi aramalarda numara; isim aramasında null */
function ticketNumberQuery(query: string) {
    const q = query.trim().replace(/^#/, "").replace(/^ticket-?/i, "");
    return /^\d{2,}$/.test(q) ? q : null;
}

/** Numarası (ya da adı) eşleşen ticketler: tam eşleşen en üstte, sonra en yeni */
function numberHits(guildId: string, num: string) {
    const out: { channel: Channel; r: Result; exact: boolean; }[] = [];
    const data: any = GuildChannelStore.getChannels(guildId);
    for (const entry of data?.SELECTABLE ?? []) {
        const ch = entry?.channel as Channel | undefined;
        if (!isTicketChannel(ch) || !ch.name.includes(num)) continue;
        const exact = ch.name.split(/[^0-9]+/).includes(num);
        out.push({ channel: ch, r: computeState(ch), exact });
    }
    out.sort((a, b) => +b.exact - +a.exact || snowflakeTime(b.channel.id) - snowflakeTime(a.channel.id));
    return out.slice(0, 30);
}

function DeskSearch({ guildId, selected, query, setQuery }: { guildId: string; selected: string | null; query: string; setQuery(q: string): void; }) {
    useRevision();
    const [focus, setFocus] = useState(false);
    const now = Date.now();
    const num = ticketNumberQuery(query);
    const hits = query.trim() && !num ? tagHits(guildId, query) : [];
    const nums = num ? numberHits(guildId, num) : [];
    const suggestions = !query.trim() && focus ? topTaggedStaff(guildId) : [];

    return (
        <>
            <div className="vc-ticket-desk-search">
                <input
                    type="text"
                    placeholder="🔍 Ticket no ya da etiketlenen yetkili (ör. 22585, Vexo)"
                    value={query}
                    onChange={e => setQuery(e.currentTarget.value)}
                    onFocus={() => setFocus(true)}
                    onBlur={() => setTimeout(() => setFocus(false), 200)}
                    onKeyDown={e => { if (e.key === "Escape") { setQuery(""); (e.currentTarget as HTMLInputElement).blur(); } }}
                />
                {query && <button type="button" className="vc-ticket-desk-search-clear" title="Aramayı temizle" onClick={() => setQuery("")}>✕</button>}
            </div>
            {suggestions.length > 0 && (
                <div className="vc-ticket-desk-chips">
                    {suggestions.map(sg => (
                        <span key={sg.id} className="vc-ticket-desk-chip" role="button" title={`${sg.name} — ${sg.tickets} tickette etiketlendi (aramak için tıkla). Not: bu "etiketlenme" sayısıdır; Devral'daki sayı o yetkilinin SAHİBİ olduğu aktif ticketlerdir, farklı olabilir.`} onMouseDown={e => { e.preventDefault(); setQuery(sg.name); }}>
                            {sg.name} <b>{sg.tickets}</b>
                        </span>
                    ))}
                </div>
            )}
            {num && (
                <>
                    <div className="vc-ticket-desk-sub">
                        {nums.length ? `${nums.length} ticket · numarası "${num}" içeren` : `Numarası "${num}" içeren açık ticket yok (kapanmış olabilir)`}
                    </div>
                    <div className="vc-ticket-desk-list">
                        {nums.map(({ channel, r }) => {
                            const last = r.last;
                            return (
                                <div
                                    key={channel.id}
                                    className="vc-ticket-desk-item vc-ticket-desk-hit"
                                    data-selected={selected === channel.id ? "1" : "0"}
                                    data-state={r.state}
                                    data-by={r.by}
                                    data-owner={r.owner}
                                    data-handoff={r.handoff?.type}
                                    role="button"
                                    title={stateLabel(r)}
                                    onClick={() => NavigationRouter.transitionTo(`/channels/${guildId}/${channel.id}`)}
                                    onContextMenu={e => openTicketMenu(e, channel)}
                                >
                                    {last?.avatar ? <img className="vc-ticket-desk-av" src={last.avatar} alt="" /> : <span className="vc-ticket-desk-av vc-ticket-desk-av--none" />}
                                    <div className="vc-ticket-desk-body">
                                        <div className="vc-ticket-desk-line">
                                            <span className="vc-ticket-desk-name">{isPinnedTicket(channel) && "📌 "}#{channel.name}</span>
                                            {last && <span className="vc-ticket-desk-ago" title="Son hareket">{ago(last.ts, now)}</span>}
                                        </div>
                                        <div className="vc-ticket-desk-who">{r.state === "unknown" ? "yükleniyor…" : stateLabel(r)}</div>
                                        {last && <div className="vc-ticket-desk-preview">{last.name}: {last.button !== undefined ? `butona bastı${last.button ? ` (${last.button})` : ""}` : last.preview || "(mesaj)"}</div>}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </>
            )}
            {query.trim() && !num && (
                <>
                    <div className="vc-ticket-desk-sub">
                        {hits.length ? `${hits.length} ticket · en son etiketlenen en üstte` : "Bu isimle etiketlenen ticket yok"}
                        {" · "}her ticketin son 50 mesajına bakılır
                    </div>
                    <div className="vc-ticket-desk-list">
                        {hits.map(h => (
                            <div
                                key={h.channel.id}
                                className="vc-ticket-desk-item vc-ticket-desk-hit"
                                data-selected={selected === h.channel.id ? "1" : "0"}
                                data-state={h.r.state}
                                data-by={h.r.by}
                                data-owner={h.r.owner}
                                role="button"
                                title={stateLabel(h.r)}
                                onClick={() => NavigationRouter.transitionTo(`/channels/${guildId}/${h.channel.id}`)}
                            >
                                {h.taggedAvatar ? <img className="vc-ticket-desk-av" src={h.taggedAvatar} alt="" /> : <span className="vc-ticket-desk-av vc-ticket-desk-av--none" />}
                                <div className="vc-ticket-desk-body">
                                    <div className="vc-ticket-desk-line">
                                        <span className="vc-ticket-desk-name">{isPinnedTicket(h.channel) && "📌 "}#{h.channel.name}</span>
                                        <span className="vc-ticket-desk-ago" title="En son etiketlenme">{ago(h.ts, now)}</span>
                                    </div>
                                    <div className="vc-ticket-desk-who">{h.tagged}{h.count > 1 ? ` · ${h.count} kez` : ""}</div>
                                    <div className="vc-ticket-desk-preview">{h.by} etiketledi · {stateLabel(h.r)}</div>
                                </div>
                            </div>
                        ))}
                    </div>
                </>
            )}
        </>
    );
}

interface StaffVoice { room: string; afk: boolean; mute: boolean; deaf: boolean; }

/** Yetkili bu sunucuda, senin görebildiğin bir ses odasındaysa bilgisi (gizli odalar Discord'daki gibi gösterilmez). */
function staffVoice(guildId: string, uids: string[]): StaffVoice | null {
    for (const uid of uids) {
        const v = VoiceStateStore.getVoiceState(guildId, uid);
        const ch = v?.channelId ? ChannelStore.getChannel(v.channelId) : null;
        if (!v || !ch || !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, ch)) continue;
        return {
            room: ch.name,
            afk: (GuildStore.getGuild(guildId) as any)?.afkChannelId === ch.id,
            mute: !!(v.selfMute || v.mute || v.suppress),
            deaf: !!(v.selfDeaf || v.deaf),
        };
    }
    return null;
}

// ---- masa: DEVRAL sekmesi (DC'den ayrılan / başka staff'ın aktif ticketlerini kendine çek)
function DeskClaim({ guildId }: { guildId: string; }) {
    useRevision();
    const selected = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId());
    const groups = collectByStaff(guildId);
    // Biri sese girince/çıkınca ya da sesini kapatınca liste hemen güncellensin
    const voiceJson = useStateFromStores([VoiceStateStore, ChannelStore, PermissionStore],
        () => JSON.stringify(groups.map(g => staffVoice(guildId, g.uids))),
        [guildId, groups.map(g => g.uids.join()).join("|")]);
    const voices: (StaffVoice | null)[] = JSON.parse(voiceJson);
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
    const toggle = (name: string) => setExpanded(prev => { const n = new Set(prev); if (n.has(name)) n.delete(name); else n.add(name); return n; });
    const now = Date.now();
    // Bekleme filtresi: 0 = tümü, 1 = 30 dk - 1 saat, 2 = 1 saat üzeri
    const [wait, setWait] = useState<WaitLevel>(0);
    const pickWait = (w: WaitLevel) => { setWait(cur => cur === w ? 0 : w); setExpanded(new Set()); };
    const waitTotals = [0, 0, 0];
    const views = groups.map((g, i) => {
        const ticks = g.ids.flatMap(id => {
            const ch = ChannelStore.getChannel(id);
            if (!ch) return [];
            const r = computeState(ch);
            return [{ id, ch, r, level: waitLevel(r, now) }];
        });
        const waits = [0, 0, 0];
        for (const t of ticks) { waits[t.level]++; waitTotals[t.level]++; }
        // 30 dk'yı geçenler en üstte, en uzun bekleyen önce; diğerlerinin sırası değişmez
        const shown = (wait ? ticks.filter(t => t.level === wait) : ticks)
            .sort((a, b) => a.level && b.level ? a.r.waitSince! - b.r.waitSince! : +!!b.level - +!!a.level);
        return { g, voice: voices[i], waits, shown };
    }).filter(v => !wait || v.shown.length);
    // Süzülmüşken en uzun bekleyeni olan yetkili üstte
    if (wait) views.sort((a, b) => a.shown[0].r.waitSince! - b.shown[0].r.waitSince!);
    const waitName = wait === 2 ? "1 saatten uzun bekleyen" : wait === 1 ? "30 dk - 1 saat bekleyen" : "aktif";
    const claimAll = (name: string, ids: string[], voice?: StaffVoice | null) => {
        Alerts.show({
            title: "Ticketleri devral",
            body: `${voice && !voice.afk ? `🔊 ${name} şu an seste (${voice.room}), müsait olabilir. ` : ""}${name} adlı yetkilinin ${ids.length} ${waitName} ticketini KENDİNE çekeceksin. Bunlar "Senin ticketlerin"e geçer ve 🤝 işareti taşır. Kanala mesaj GİTMEZ. Onaylıyor musun?`,
            confirmText: `Devral (${ids.length})`,
            cancelText: "Vazgeç",
            onConfirm: () => { bulkClaim(ids, name); },
        });
    };
    return (
        <>
            <div className="vc-ticket-desk-sub">
                Başka yetkililerin aktif ticketleri · satıra tıkla = ticketleri gör · tek tek devralabilirsin (kanala mesaj gitmez)
            </div>
            {groups.length > 0 && (
                <div className="vc-ticket-desk-hours">
                    {([[0, "Tümü"], [1, "⏳ 30–60 dk"], [2, "🔥 1 saat+"]] as [WaitLevel, string][]).map(([w, label]) => (
                        <button
                            key={w}
                            type="button"
                            className="vc-ticket-desk-hour vc-ticket-desk-waitbtn"
                            data-wait={w}
                            data-on={wait === w ? "1" : "0"}
                            title={w ? `Müşterisi ${w === 2 ? "1 saatten uzun süredir" : "30 dakika ile 1 saat arası"} cevap bekleyen ticketler` : "Tüm aktif ticketler"}
                            onClick={() => pickWait(w)}
                        >
                            {label}{w ? ` (${waitTotals[w]})` : ""}
                        </button>
                    ))}
                </div>
            )}
            {groups.length === 0 && <div className="vc-ticket-desk-empty">Başka staff'ta aktif ticket yok 🎉</div>}
            {groups.length > 0 && views.length === 0 && <div className="vc-ticket-desk-empty">Bu kadar bekleyen ticket yok 🎉</div>}
            <div className="vc-ticket-desk-list">
                {views.map(({ g, voice, waits, shown }) => {
                    // Süzülmüşken gruplar açık gelir; tıklama yine açar/kapatır
                    const isOpen = expanded.has(g.name) !== !!wait;
                    const ids = shown.map(t => t.id);
                    return (
                        <div key={g.name} className="vc-ticket-desk-claim-group" data-open={isOpen ? "1" : "0"} data-wait={wait || (waits[2] ? 2 : waits[1] ? 1 : 0)}>
                            <div
                                className="vc-ticket-desk-claim-row"
                                role="button"
                                title={isOpen ? "Ticketleri gizle" : "Ticketleri gör (devralmadan önce)"}
                                onClick={() => toggle(g.name)}
                            >
                                <span className="vc-ticket-desk-claim-caret">{isOpen ? "▾" : "▸"}</span>
                                {g.avatar ? <img className="vc-ticket-desk-av" src={g.avatar} alt="" /> : <span className="vc-ticket-desk-av vc-ticket-desk-av--none" />}
                                <div className="vc-ticket-desk-body">
                                    <div className="vc-ticket-desk-name">{g.name}</div>
                                    {voice && (
                                        <div
                                            className="vc-ticket-desk-claim-voice"
                                            data-afk={voice.afk ? "1" : "0"}
                                            title={`Şu an seste: ${voice.room}${voice.afk ? " (AFK odası)" : ""}${voice.deaf ? " · sağırlaştırılmış" : voice.mute ? " · mikrofonu kapalı" : ""}`}
                                        >
                                            <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
                                                <path d="M12 3a1 1 0 0 0-1.7-.7L6.6 6H4a2 2 0 0 0-2 2v8c0 1.1.9 2 2 2h2.6l3.7 3.7A1 1 0 0 0 12 21Zm4.5 3.2a1 1 0 0 1 1.4 0 8.5 8.5 0 0 1 0 11.6 1 1 0 1 1-1.4-1.4 6.5 6.5 0 0 0 0-8.8 1 1 0 0 1 0-1.4Z" />
                                            </svg>
                                            <span className="vc-ticket-desk-claim-voice-room">{voice.afk ? "AFK" : "Seste"} · {voice.room}</span>
                                            {voice.deaf ? <span>🎧✕</span> : voice.mute ? <span>🔇</span> : null}
                                        </div>
                                    )}
                                    <div className="vc-ticket-desk-who">{wait ? `${g.ids.length} ticketten ${ids.length} tanesi` : `${g.ids.length} aktif ticket`}</div>
                                    <div className="vc-ticket-desk-claim-counts">
                                        {CLAIM_COUNT_ORDER.map(s => g.counts[s.k]
                                            ? (
                                                <span key={s.k} className="vc-ticket-desk-claim-cnt" data-state={s.k} title={`${g.counts[s.k]} ${s.label}`}>
                                                    <span className="vc-ticket-desk-claim-cntdot" />{g.counts[s.k]}
                                                </span>
                                            )
                                            : null)}
                                        {waits[1] > 0 && <span className="vc-ticket-desk-wait" data-wait="1" title={`${waits[1]} ticket 30 dk - 1 saat arası cevap bekliyor`}>⏳ {waits[1]}</span>}
                                        {waits[2] > 0 && <span className="vc-ticket-desk-wait" data-wait="2" title={`${waits[2]} ticket 1 saatten uzun süredir cevap bekliyor`}>🔥 {waits[2]}</span>}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    className="vc-ticket-desk-claim-btn"
                                    title={`${g.name} adlı yetkilinin ${ids.length} ${waitName} ticketinin HEPSİNİ kendine çek`}
                                    onClick={e => { e.stopPropagation(); claimAll(g.name, ids, voice); }}
                                >
                                    Devral ({ids.length})
                                </button>
                            </div>
                            {isOpen && (
                                <div className="vc-ticket-desk-claim-sub">
                                    {shown.map(({ id, ch, r, level }) => {
                                        return (
                                            <div
                                                key={id}
                                                className="vc-ticket-desk-claim-tick"
                                                data-state={r.state}
                                                data-wait={level}
                                                data-selected={selected === id ? "1" : "0"}
                                                role="button"
                                                title="Tıkla: ticket'a git (önizle)"
                                                onClick={() => NavigationRouter.transitionTo(`/channels/${guildId}/${id}`)}
                                            >
                                                <span className="vc-ticket-desk-mine-hash">#</span>
                                                <span className="vc-ticket-desk-claim-tickname">{displayNameOf(ch)}</span>
                                                {level
                                                    ? <span className="vc-ticket-desk-wait" data-wait={level} title="Müşteri bu süredir cevap bekliyor (yetkilinin son cevabından sonraki ilk mesajdan beri)">{level === 2 ? "🔥" : "⏳"} {waitText(r.waitSince!, now)}</span>
                                                    : r.last && <span className="vc-ticket-time">{ago(r.last.ts, now)}</span>}
                                                <button
                                                    type="button"
                                                    className="vc-ticket-desk-claim-one"
                                                    title="Sadece bu ticket'ı devral"
                                                    onClick={e => { e.stopPropagation(); bulkClaim([id], g.name); }}
                                                >
                                                    Devral
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </>
    );
}

function DeskPanel() {
    const rev = useRevision();
    const s = settings.use(["deskMode", "waitWarnMinutes", "deskPanelWidth", "deskHidePinned", "closeAfterAmount", "closeAfterUnit"]);
    const guildId = useStateFromStores([SelectedGuildStore], () => SelectedGuildStore.getGuildId());
    const selected = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId());
    const [top, setTop] = useState(0);
    const [query, setQuery] = useState("");
    const [tab, setTab] = useState<"open" | "all" | "claim">("open");
    const [hours, setHours] = useState<"all" | "0-1" | "1-3" | "3-5" | "5-10">("all");
    const [colors, setColors] = useState<string[]>([]); // "Tüm ticketler" renk filtresi (countKey); boş = hepsi

    // Panel, kanal listesinin üst hizasından başlasın (Discord'un üst çubuğu altında)
    useEffect(() => {
        const measure = () => {
            const nav = document.querySelector(".vc-ticket-replied-marker")?.closest("nav")
                ?? document.querySelector('nav[class*="container"]');
            const t = nav ? Math.round(nav.getBoundingClientRect().top) : 0;
            setTop(x => x === t ? x : t);
        };
        measure();
        const id = setInterval(measure, 2000);
        window.addEventListener("resize", measure);
        return () => { clearInterval(id); window.removeEventListener("resize", measure); };
    }, []);

    if (!s.deskMode || !guildId || !isGuildEnabled(guildId)) return null;
    void rev;
    const open = tab === "open";
    const claim = tab === "claim";
    const { items, loading } = claim ? { items: [] as DeskItem[], loading: 0 } : open ? collectUnanswered(guildId) : collectAll(guildId);
    const now = Date.now();
    const limit = Math.max(1, Number(s.waitWarnMinutes) || 30) * 60000;
    // Saat aralığı filtresi: son mesajın kaç saat önce olduğuna göre
    const HOUR_RANGES: Record<string, [number, number]> = { "0-1": [0, 1], "1-3": [1, 3], "3-5": [3, 5], "5-10": [5, 10] };
    const inHours = hours === "all" ? items : items.filter(i => {
        const t = i.r.last?.ts;
        if (!t) return false;
        const h = (now - t) / 3600000;
        const [lo, hi] = HOUR_RANGES[hours];
        return h >= lo && h < hi;
    });
    // Renk düğmelerindeki sayılar seçili saat aralığına göredir
    const colorCounts: Record<string, number> = {};
    if (tab === "all") for (const i of inHours) { const k = countKey(i.r); colorCounts[k] = (colorCounts[k] ?? 0) + 1; }
    const byColor = tab === "all" && colors.length ? inHours.filter(i => colors.includes(countKey(i.r))) : inHours;
    // "tüm" sekmesi: süzdükten SONRA en yeni 200 (ağır yükte DOM şişmesin, eski ticketler de süzülünce bulunsun)
    const visibleItems = open ? byColor : byColor.slice(0, 200);

    return (
        <div className="vc-ticket-desk-panel" style={{ top }}>
            <div className="vc-ticket-desk-head">
                <div className="vc-ticket-desk-tabs">
                    <button type="button" className="vc-ticket-desk-tab" data-on={open ? "1" : "0"} onClick={() => setTab("open")}>
                        Cevapsızlar{open ? ` (${items.length})` : ""}
                    </button>
                    <button type="button" className="vc-ticket-desk-tab" data-on={tab === "all" ? "1" : "0"} onClick={() => setTab("all")}>
                        Tüm ticketler
                    </button>
                    <button type="button" className="vc-ticket-desk-tab" data-on={claim ? "1" : "0"} title="DC'den ayrılan / başka staff'ın ticketlerini kendine çek" onClick={() => setTab("claim")}>
                        Devral
                    </button>
                </div>
                <button
                    type="button"
                    className="vc-ticket-desk-close"
                    title="Ticket masasını kapat"
                    onClick={() => { settings.store.deskMode = false; applyDesk(); }}
                >
                    ✕
                </button>
            </div>
            {tab === "all" && (
                <div className="vc-ticket-desk-cleanup">
                    {ttBatch.running ? (
                        <>
                            <span className="vc-ticket-desk-cleanup-prog">
                                ⏳ {ttBatch.done}/{ttBatch.total} · {ttBatch.kind === "close" ? "kapattı" : "sildi"}:{ttBatch.ok} · atladı:{ttBatch.skipped}{ttBatch.failed ? ` · hata:${ttBatch.failed}` : ""}{ttBatch.current ? ` · #${ttBatch.current}` : ""}
                            </span>
                            <button type="button" className="vc-ticket-desk-cleanup-stop" onClick={() => { ttBatch.cancel = true; bump(); }}>{ttBatch.cancel ? "Durduruluyor…" : "Durdur"}</button>
                        </>
                    ) : (() => {
                        const n = countClosed(guildId);
                        const c = closeCandidates(guildId).length;
                        const waiting = closeWaitingCount(guildId);
                        const waitLabel = closeWaitLabel();
                        return (
                            <>
                                <button
                                    type="button"
                                    className="vc-ticket-desk-cleanup-btn vc-ticket-desk-cleanup-btn--close"
                                    disabled={!c}
                                    title={waitLabel
                                        ? `Kapanış mesajı atılmış ve üzerinden ${waitLabel} geçmiş gri ticketleri sırayla Close ile kapatır.${waiting ? ` ${waiting} ticket henüz süreyi doldurmadı.` : ""}`
                                        : "Kapanış mesajı atılmış (gri) ticketleri sırayla Close düğmesiyle kapatır — bot otomatik kapatmış ya da yetkili elle kapatmış, hepsi."}
                                    onClick={() => ttRunCloseBatch(guildId)}
                                >
                                    🔒 Kapat{c ? ` (${c})` : ""}
                                </button>
                                <button
                                    type="button"
                                    className="vc-ticket-desk-cleanup-btn"
                                    disabled={!n}
                                    title="Tüm closed ticketleri SIRAYLA transcript alıp (onay doğrulanınca) siler. Onay gelmeyeni ASLA silmez."
                                    onClick={() => ttRunBatch(guildId)}
                                >
                                    🧹 Closed'leri temizle{n ? ` (${n})` : ""}
                                </button>
                            </>
                        );
                    })()}
                </div>
            )}
            {open && <DeskSearch guildId={guildId} selected={selected} query={query} setQuery={setQuery} />}
            {claim && <DeskClaim guildId={guildId} />}
            {!claim && !query.trim() && (
                <div className="vc-ticket-desk-hours">
                    {(["0-1", "1-3", "3-5", "5-10", "all"] as const).map(h => (
                        <button
                            key={h}
                            type="button"
                            className="vc-ticket-desk-hour"
                            data-on={hours === h ? "1" : "0"}
                            onClick={() => setHours(h)}
                            title={h === "all" ? "Tüm ticketler" : `Son mesajı ${h} saat önce olan ticketler`}
                        >
                            {h === "all" ? "Tümü" : h}
                        </button>
                    ))}
                </div>
            )}
            {tab === "all" && (
                <div className="vc-ticket-desk-colors">
                    {COUNTER_ORDER.filter(o => colorCounts[o.key] || colors.includes(o.key)).map(o => {
                        const on = colors.includes(o.key);
                        return (
                            <button
                                key={o.key}
                                type="button"
                                className="vc-ticket-counter-pill vc-ticket-desk-color"
                                data-k={o.key}
                                data-dim={colors.length && !on ? "1" : "0"}
                                aria-pressed={on}
                                title={`${colorCounts[o.key] ?? 0} ${o.label} — ${on ? "filtreden çıkar" : "yalnız bunları göster (birden fazla seçilebilir)"}`}
                                onClick={() => setColors(c => c.includes(o.key) ? c.filter(k => k !== o.key) : [...c, o.key])}
                            >
                                {on ? "✓ " : ""}{colorCounts[o.key] ?? 0}
                            </button>
                        );
                    })}
                    {colors.length > 0 && (
                        <button type="button" className="vc-ticket-desk-color-clear" onClick={() => setColors([])}>Tüm renkler</button>
                    )}
                </div>
            )}
            {open && !query.trim() && items.length > 0 && (
                <div className="vc-ticket-desk-stats">
                    {(() => {
                        const tag = items.filter(i => i.tagged).length;
                        const fresh = items.filter(i => !i.tagged && i.r.state === "none").length;
                        const btn = items.filter(i => !i.tagged && i.r.state !== "none").length;
                        const late = items.filter(i => now - i.since > limit).length;
                        return (
                            <>
                                {tag > 0 && <span className="vc-ticket-desk-stat" data-k="mention" title="Birinin seni etiketlediği, sana ait olmayan ticket">{tag} etiketlendin</span>}
                                {fresh > 0 && <span className="vc-ticket-desk-stat" data-k="none" title="Müşteri yazdı, kimse cevap vermedi">{fresh} yeni</span>}
                                {btn > 0 && <span className="vc-ticket-desk-stat" data-k="button" title="Müşteri bot butonuna bastı, kimse cevap vermedi">{btn} butona bastı</span>}
                                {late > 0 && <span className="vc-ticket-desk-stat" data-k="late" title={`${Math.round(limit / 60000)} dakikadan uzun bekleyen`}>{late} uzun bekliyor</span>}
                            </>
                        );
                    })()}
                </div>
            )}
            {!claim && (!open || !query.trim()) && <div className="vc-ticket-desk-sub">
                {open ? "En uzun bekleyen en üstte" : "En yeni ticket en üstte"}{byColor.length > visibleItems.length ? ` · ${byColor.length} ticketin ilk ${visibleItems.length} tanesi` : ""}{loading ? ` · ${loading} ticket yükleniyor…` : ""}
            </div>}
            {!claim && (!open || !query.trim()) && <div className="vc-ticket-desk-list">
                {visibleItems.length === 0 && (
                    <div className="vc-ticket-desk-empty">{loading ? "Ticketler yükleniyor…" : (tab === "all" && colors.length > 0) ? "Seçili renkte ticket yok" : (hours !== "all" && items.length > 0) ? "Bu saat aralığında ticket yok" : open ? "Cevapsız ticket yok 🎉" : "Ticket yok"}</div>
                )}
                {visibleItems.map(({ channel, r, since, tagged }) => {
                    const lu = r.lastUser ?? r.last;
                    const preview = lu?.button !== undefined
                        ? `Butona bastı${lu.button ? `: ${lu.button}` : ""}`
                        : lu?.preview || (lu ? "(mesaj)" : "Henüz yazmadı");
                    const urgent = open && now - since > limit;
                    const previewText = tagged ? `🔔 Etiketlendin · ${preview}`
                        : r.handoff?.type === "release" ? `↩️ ${r.handoff.by} boşa bıraktı · ${preview}` : preview;
                    return (
                        <div
                            key={channel.id}
                            className="vc-ticket-desk-item"
                            data-selected={selected === channel.id ? "1" : "0"}
                            data-urgent={urgent ? "1" : "0"}
                            data-state={r.state}
                            data-by={r.by}
                            data-owner={r.owner}
                            data-handoff={r.handoff?.type}
                            data-mention={tagged ? "1" : "0"}
                            role="button"
                            onClick={() => NavigationRouter.transitionTo(`/channels/${guildId}/${channel.id}`)}
                            onContextMenu={e => openTicketMenu(e, channel)}
                        >
                            {lu?.avatar ? <img className="vc-ticket-desk-av" src={lu.avatar} alt="" /> : <span className="vc-ticket-desk-av vc-ticket-desk-av--none" />}
                            <div className="vc-ticket-desk-body">
                                <div className="vc-ticket-desk-line">
                                    <span className="vc-ticket-desk-name">{isPinnedTicket(channel) && "📌 "}#{channel.name}</span>
                                    {r.state === "closed" && (r.closedByBot || r.closedBotTag) && <span className="vc-ticket-botclose" title={r.closedBotTag ? "Ticket kapandıktan sonra bot bir mesaj attı (sayaç kapanışta kalır)" : "Kapanışı bot otomatik attı (yetkili eli değil)"}>bot</span>}
                                    {r.noClose && <span className="vc-ticket-noclose" title="Korumalı: adı değiştirilmiş ya da 'kapatmayın' notu var — toplu/otomatik kapatma bu tickete dokunmaz">🛡️</span>}
                                    <span className="vc-ticket-desk-ago" title={open ? "Bekleme süresi" : "Son hareket"}>{ago(since, now)}</span>
                                </div>
                                <div className="vc-ticket-desk-preview">{lu?.name && <span className="vc-ticket-desk-who">{lu.name} · </span>}{previewText}</div>
                            </div>
                        </div>
                    );
                })}
            </div>}
        </div>
    );
}

// ---- masa: bulunduğun ses odası (masayı kapatmadan kimin girdiğini görmek için)

const SpeakingStore: { isSpeaking(userId: string): boolean; } & any = findStoreLazy("SpeakingStore");
const NEW_JOIN_MS = 3 * 60_000;

interface VoiceRow { id: string; mute: boolean; deaf: boolean; stream: boolean; video: boolean; at: number; }

function DeskVoice() {
    useRevision(); // süre/"yeni" etiketi için dakikalık yenileme
    const vcId = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getVoiceChannelId());
    const json = useStateFromStores([VoiceStateStore], () => {
        if (!vcId) return "[]";
        const states = Object.values((VoiceStateStore as any).getVoiceStatesForChannel(vcId) ?? {}) as any[];
        return JSON.stringify(states.map((v): VoiceRow => ({
            id: v.userId,
            mute: !!(v.selfMute || v.mute || v.suppress),
            deaf: !!(v.selfDeaf || v.deaf),
            stream: !!v.selfStream,
            video: !!v.selfVideo,
            at: Number(v.connectedAt) || 0,
        })));
    }, [vcId]);
    const rows: VoiceRow[] = JSON.parse(json);
    const speaking = useStateFromStores([SpeakingStore], () => rows.filter(r => SpeakingStore.isSpeaking?.(r.id)).map(r => r.id).join(","), [json]);

    const channel = vcId ? ChannelStore.getChannel(vcId) : null;
    if (!channel || !rows.length) return null;

    const me = UserStore.getCurrentUser()?.id;
    const gid = channel.guild_id;
    const now = Date.now();
    rows.sort((a, b) => a.at - b.at);

    return (
        <div className="vc-ticket-desk-voice">
            <div
                className="vc-ticket-desk-voice-head"
                role="button"
                title="Ses odasına git"
                // onClick yerine onMouseDown: kutu konuşma/ses durumu değişince sık yeniden çiziliyor,
                // onClick'in bas-bırak'ı aynı düğümde tamamlanamayıp yutulabiliyordu; onMouseDown basar basmaz gider.
                onMouseDown={e => { if (e.button === 0) NavigationRouter.transitionTo(`/channels/${gid ?? "@me"}/${channel.id}`); }}
            >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                    <path d="M12 3a1 1 0 0 0-1.7-.7L6.6 6H4a2 2 0 0 0-2 2v8c0 1.1.9 2 2 2h2.6l3.7 3.7A1 1 0 0 0 12 21Zm4.5 3.2a1 1 0 0 1 1.4 0 8.5 8.5 0 0 1 0 11.6 1 1 0 1 1-1.4-1.4 6.5 6.5 0 0 0 0-8.8 1 1 0 0 1 0-1.4Z" />
                </svg>
                <span className="vc-ticket-desk-voice-name">{channel.name}</span>
                <span className="vc-ticket-desk-voice-count">{rows.length}</span>
            </div>
            {rows.map(r => {
                const u = UserStore.getUser(r.id);
                const name = (gid && GuildMemberStore.getNick(gid, r.id)) || (u as any)?.globalName || u?.username || r.id;
                const fresh = r.id !== me && r.at > 0 && now - r.at < NEW_JOIN_MS;
                return (
                    <div key={r.id} className="vc-ticket-desk-voice-user" data-speaking={speaking.includes(r.id) ? "1" : "0"} data-new={fresh ? "1" : "0"}>
                        {u ? <img src={u.getAvatarURL(gid ?? undefined, 32)} alt="" /> : <span className="vc-ticket-desk-voice-noav" />}
                        <span className="vc-ticket-desk-voice-uname">{r.id === me ? `${name} (sen)` : name}</span>
                        {fresh && <span className="vc-ticket-desk-voice-new">yeni</span>}
                        {r.stream && <span className="vc-ticket-desk-voice-live">CANLI</span>}
                        {r.video && <span title="Kamera açık">📷</span>}
                        {r.deaf ? <span title="Sağırlaştırılmış">🎧✕</span> : r.mute ? <span title="Susturulmuş">🔇</span> : null}
                    </div>
                );
            })}
        </div>
    );
}

// ---- masa: solda senin ticketlerin (Discord'un listesi çok uzunken ekran dışındaki satırları çizmediği için
// kendi listemizi gösteriyoruz; böylece ticket listenin neresinde olursa olsun burada görünür)

function collectMine(guildId: string) {
    const items: { channel: Channel; r: Result; }[] = [];
    const hidePinned = settings.store.deskHidePinned !== false;
    const data: any = GuildChannelStore.getChannels(guildId);
    for (const entry of data?.SELECTABLE ?? []) {
        const ch = entry?.channel as Channel | undefined;
        if (!isTicketChannel(ch)) continue;
        const r = computeState(ch);
        if (r.state === "unknown" || !inDesk(r)) continue;
        // Sabit/önemli (kategorisiz + yeniden adlandırılmış) ticket normalde masadan gizli — üst yetkililerde.
        // AMA sen cevap verip sahiplendiysen ("...-eski-bios" gibi adı değişmiş kategorisiz ticket dahil) senin listende kalmalı.
        if (hidePinned && isPinnedTicket(ch) && r.owner !== "me") continue;
        items.push({ channel: ch, r });
    }
    // Ticket numarası sırası (açılış sırası)
    items.sort((a, b) => snowflakeTime(a.channel.id) - snowflakeTime(b.channel.id));
    return items;
}

function DeskMine() {
    const rev = useRevision();
    const s = settings.use(["deskMode", "deskOnlyMine", "deskHidePinned", "waitWarnMinutes", "showCard"]);
    const guildId = useStateFromStores([SelectedGuildStore], () => SelectedGuildStore.getGuildId());
    const selected = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId());
    const json = useStateFromStores(
        [MessageStore, GuildMemberStore, GuildRoleStore, UserStore, ReadStateStore],
        () => {
            if (!guildId || !deskActive(guildId)) return "[]";
            return JSON.stringify(collectMine(guildId).map(({ channel, r }) => ({
                id: channel.id,
                r,
                // "Yeni müşteri mesajı": Discord okunmadı diyor VE son hareket müşteriden (bot/yetkili mesajı sayılmaz)
                unread: !!(ReadStateStore as any).hasUnread?.(channel.id) && r.last?.kind === "user",
                mentions: Number((ReadStateStore as any).getMentionCount?.(channel.id)) || 0,
            })));
        },
        [rev, guildId, s.deskMode, s.deskOnlyMine, s.deskHidePinned]
    );
    const items: { id: string; r: Result; unread: boolean; mentions: number; }[] = JSON.parse(json);
    const [hover, setHover] = useState<{ id: string; rect: DOMRect; } | null>(null);
    const [mode, setMode] = useState<null | "release" | "transfer">(null);
    const [sel, setSel] = useState<Set<string>>(() => new Set());
    const [mineTab, setMineTab] = useState<"normal" | "pinned" | "claimed">("normal");
    const [claimFrom, setClaimFrom] = useState<string>("all");

    // Gösterilen ticketlerin bilgisi eskiyse tazele (Discord satırları gizli olduğu için onlar tetiklemiyor)
    useEffect(() => {
        for (const it of items) if (!fresh.has(it.id)) enqueue(it.id);
    }, [json]);

    // Görünür alan dışında (üstte/altta) kalan "yeni müşteri mesajı"lı ticketler için kayan pil.
    const rootRef = useRef<HTMLDivElement>(null);
    const scrollerRef = useRef<HTMLElement | null>(null);
    const [pills, setPills] = useState({ above: 0, below: 0, left: 0, top: 0, bottom: 0, width: 0 });
    useEffect(() => {
        const root = rootRef.current;
        if (!root) return;
        let sc: HTMLElement | null = root.parentElement;
        while (sc) {
            const oy = getComputedStyle(sc).overflowY;
            if ((oy === "auto" || oy === "scroll") && sc.scrollHeight > sc.clientHeight + 4) break;
            sc = sc.parentElement;
        }
        scrollerRef.current = sc;
        let raf = 0;
        const compute = () => {
            raf = 0;
            const r = rootRef.current, s2 = scrollerRef.current;
            if (!r || !s2) { setPills(p => (p.above || p.below) ? { ...p, above: 0, below: 0 } : p); return; }
            const b = s2.getBoundingClientRect();
            const rows = r.querySelectorAll<HTMLElement>('.vc-ticket-desk-mine-row[data-unread="1"]');
            let above = 0, below = 0;
            rows.forEach(rw => {
                const rr = rw.getBoundingClientRect();
                if (rr.bottom <= b.top + 1) above++;
                else if (rr.top >= b.bottom - 1) below++;
            });
            setPills({ above, below, left: b.left, top: b.top, bottom: b.bottom, width: b.width });
        };
        const onScroll = () => { if (!raf) raf = requestAnimationFrame(compute); };
        compute();
        sc?.addEventListener("scroll", onScroll, { passive: true });
        window.addEventListener("resize", onScroll);
        return () => { if (raf) cancelAnimationFrame(raf); sc?.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); };
    }, [json, mineTab, claimFrom]);

    if (!guildId || !s.deskMode) return null;
    const now = Date.now();
    const hovered = hover && items.find(i => i.id === hover.id);
    const hoveredCh = hovered ? ChannelStore.getChannel(hovered.id) : null;

    // Normal / Sabit / Devralınan ayrımı. Devralınanlar diğerlerine karışmasın: Normal/Sabit'ten çıkar.
    const pinnedOf = (id: string) => { const c = ChannelStore.getChannel(id); return !!(c && isPinnedTicket(c)); };
    const claimedItems = items.filter(i => i.r.claimed);
    const rest = items.filter(i => !i.r.claimed);
    const normalItems = rest.filter(i => !pinnedOf(i.id));
    const pinnedItems = rest.filter(i => pinnedOf(i.id));
    // 3 kademeli sıralama (satır rengiyle birebir aynı koşullar; Discord'un okundu/okunmadı durumundan BAĞIMSIZ):
    //   0 = TURUNCU (state="awaiting" = müşteri en son yazmış, cevap bekliyor) — yeniden eskiye
    //   1 = YEŞİL/diğer (mine/staff/button vb.) — yeniden eskiye
    //   2 = GRİ (state="closed" = kapatma mesajı atılmış) — en altta ve ESKİDEN YENİYE
    const lastTs = (i: { id: string; r: Result; }) => i.r.last?.ts || snowflakeTime(i.id) || 0;
    const tier = (i: (typeof items)[number]) => i.r.state === "awaiting" ? 0 : i.r.state === "closed" ? 2 : 1;
    const byTwoTier = (a: (typeof items)[number], b: (typeof items)[number]) => {
        const ta = tier(a), tb = tier(b);
        if (ta !== tb) return ta - tb;
        // gri (closed) eskiden yeniye (artan); turuncu ve yeşiller yeniden eskiye (azalan).
        return ta === 2 ? lastTs(a) - lastTs(b) : lastTs(b) - lastTs(a);
    };
    // Yerel sabitlenenler kendi listesinin EN ÜSTÜNDE kalsın (önemli ticket gözden kaçmasın).
    const localPinFirst = (a: (typeof items)[number], b: (typeof items)[number]) => (+isLocalPinned(b.id) - +isLocalPinned(a.id));
    const sortMine = (a: (typeof items)[number], b: (typeof items)[number]) => localPinFirst(a, b) || byTwoTier(a, b);
    claimedItems.sort(sortMine);
    normalItems.sort(sortMine);
    pinnedItems.sort(sortMine);
    // Devralınanları "kimden alındığı"na göre grupla (alt sekmeler); eski devralmalarda kaynak yoksa "Diğer".
    const claimFromOf = (i: { r: Result; }) => i.r.claimedFrom || "Diğer";
    const claimSources = [...new Set(claimedItems.map(claimFromOf))].sort((a, b) => a.localeCompare(b, "tr"));
    const shownClaimed = claimFrom === "all" ? claimedItems : claimedItems.filter(i => claimFromOf(i) === claimFrom);
    const shown = mineTab === "claimed" ? shownClaimed : mineTab === "pinned" ? pinnedItems : normalItems;
    const switchTab = (t: "normal" | "pinned" | "claimed") => { setMineTab(t); setSel(new Set()); if (t === "claimed") setClaimFrom("all"); };

    // Görünür alan dışında kalan "yeni müşteri mesajı"na kaydır (pil tıklaması). Açılınca okundu sayılır, pil güncellenir.
    const scrollToUnread = (dir: "up" | "down") => {
        const r = rootRef.current, s2 = scrollerRef.current;
        if (!r || !s2) return;
        const b = s2.getBoundingClientRect();
        const rows = [...r.querySelectorAll<HTMLElement>('.vc-ticket-desk-mine-row[data-unread="1"]')];
        if (dir === "up") {
            const c = rows.filter(rw => rw.getBoundingClientRect().bottom <= b.top + 1);
            c[c.length - 1]?.scrollIntoView({ block: "center", behavior: "smooth" });
        } else {
            const c = rows.filter(rw => rw.getBoundingClientRect().top >= b.bottom - 1);
            c[0]?.scrollIntoView({ block: "center", behavior: "smooth" });
        }
    };

    const ids = shown.map(i => i.id);
    const allSelected = ids.length > 0 && ids.every(id => sel.has(id));
    const toggleOne = (id: string) => setSel(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    const toggleAll = () => setSel(allSelected ? new Set() : new Set(ids));
    const startMode = (m: "release" | "transfer") => { setMode(m); setSel(new Set()); };
    const cancelMode = () => { setMode(null); setSel(new Set()); };
    const confirmBulk = () => {
        const chosen = ids.filter(id => sel.has(id));
        if (!chosen.length) return;
        if (mode === "release") { bulkApply(chosen, "release"); cancelMode(); }
        else if (mode === "transfer" && guildId) { openBulkTransferModal(guildId, chosen); cancelMode(); }
    };

    return (
        <div className="vc-ticket-desk-mine" data-bulk={mode ? "1" : "0"} ref={rootRef}>
            {pills.above > 0 && (
                <div className="vc-ticket-desk-mine-pill vc-ticket-desk-mine-pill--top" role="button"
                    title="Yukarıda kalan yeni müşteri mesajına git"
                    style={{ left: pills.left + 8, top: pills.top + 6, width: Math.max(0, pills.width - 16) }}
                    onClick={() => scrollToUnread("up")}>
                    ↑ {pills.above} yeni müşteri mesajı
                </div>
            )}
            {pills.below > 0 && (
                <div className="vc-ticket-desk-mine-pill vc-ticket-desk-mine-pill--bottom" role="button"
                    title="Aşağıda kalan yeni müşteri mesajına git"
                    style={{ left: pills.left + 8, top: pills.bottom - 34, width: Math.max(0, pills.width - 16) }}
                    onClick={() => scrollToUnread("down")}>
                    ↓ {pills.below} yeni müşteri mesajı
                </div>
            )}
            {/* hızlı erişim: masadan çıkmadan sık kanallara git; kullanıcı istediğini ekler (2x2 ızgara) */}
            {guildId && (
                <div className="vc-ticket-desk-quickchan">
                    {getQuickList().map((q, i) => (
                        <div key={q.label + "=" + q.name + i} className="vc-ticket-desk-qc-cell">
                            <button type="button" className="vc-ticket-desk-quickbtn"
                                title={`#${q.name} kanalına git`}
                                onClick={() => gotoChannelByName(guildId, q.name)}>
                                {q.label}
                            </button>
                            <button type="button" className="vc-ticket-desk-qc-del" title="Bu kanalı kaldır"
                                onClick={e => { e.stopPropagation(); removeQuickChannel(i); }}>×</button>
                        </div>
                    ))}
                    <button type="button" className="vc-ticket-desk-qc-add" title="Hızlı erişim kanalı ekle" onClick={() => openAddQuickChannelModal(guildId)}>
                        + Ekle
                    </button>
                </div>
            )}
            {/* başlık ile oda bilgisi arasındaki toplu işlem çubuğu */}
            {shown.length > 0 && (mode === null ? (
                <div className="vc-ticket-desk-bulk">
                    <button type="button" className="vc-ticket-desk-bulkbtn" title="Birden fazla ticketi boşa düşür" onClick={() => startMode("release")}>↩ Toplu boşa düşür</button>
                    <button type="button" className="vc-ticket-desk-bulkbtn" title="Birden fazla ticketi başka yetkiliye aktar" onClick={() => startMode("transfer")}>➡ Toplu aktar</button>
                </div>
            ) : (
                <div className="vc-ticket-desk-bulkbar">
                    <div className="vc-ticket-desk-bulk-title">{mode === "release" ? "↩ Toplu boşa düşürme" : "➡ Toplu aktarma"}</div>
                    <label className="vc-ticket-check" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" checked={allSelected} onChange={toggleAll} />
                        Hepsini seç ({sel.size}/{ids.length})
                    </label>
                    <div className="vc-ticket-desk-bulk-acts">
                        <button type="button" className="vc-ticket-desk-bulk-confirm" disabled={sel.size === 0} onClick={confirmBulk}>
                            ✓ Onayla ({sel.size})
                        </button>
                        <button type="button" className="vc-ticket-desk-bulk-cancel" onClick={cancelMode}>İptal</button>
                    </div>
                </div>
            ))}
            <div className="vc-ticket-desk-mine-head">
                <span>{s.deskOnlyMine === false ? "Staff'ın baktığı ticketler" : "Senin ticketlerin"}</span>
                <span className="vc-ticket-desk-voice-count">{items.length}</span>
            </div>
            <div className="vc-ticket-desk-mine-tabs">
                <button type="button" className="vc-ticket-desk-mine-tab" data-active={mineTab === "normal" ? "1" : "0"} onClick={() => switchTab("normal")}>
                    Normal <span className="vc-ticket-desk-mine-tabn">{normalItems.length}</span>
                </button>
                <button type="button" className="vc-ticket-desk-mine-tab" data-active={mineTab === "pinned" ? "1" : "0"} onClick={() => switchTab("pinned")}>
                    📌 Sabit <span className="vc-ticket-desk-mine-tabn">{pinnedItems.length}</span>
                </button>
                <button type="button" className="vc-ticket-desk-mine-tab" data-active={mineTab === "claimed" ? "1" : "0"} onClick={() => switchTab("claimed")}>
                    🤝 Devralınan <span className="vc-ticket-desk-mine-tabn">{claimedItems.length}</span>
                </button>
            </div>
            {mineTab === "claimed" && claimSources.length > 0 && (
                <div className="vc-ticket-desk-mine-subtabs">
                    <button type="button" className="vc-ticket-desk-mine-subtab" data-active={claimFrom === "all" ? "1" : "0"} onClick={() => { setClaimFrom("all"); setSel(new Set()); }}>
                        Tümü <span className="vc-ticket-desk-mine-tabn">{claimedItems.length}</span>
                    </button>
                    {claimSources.map(src => (
                        <button key={src} type="button" className="vc-ticket-desk-mine-subtab" data-active={claimFrom === src ? "1" : "0"} title={`${src} adlı yetkiliden devraldıkların`} onClick={() => { setClaimFrom(src); setSel(new Set()); }}>
                            {src} <span className="vc-ticket-desk-mine-tabn">{claimedItems.filter(i => claimFromOf(i) === src).length}</span>
                        </button>
                    ))}
                </div>
            )}
            {shown.length === 0 && <div className="vc-ticket-desk-mine-empty">{mineTab === "claimed" ? "Devraldığın ticket yok. Sağdaki \"Devral\" sekmesinden çekebilirsin." : mineTab === "pinned" ? "Sabit ticketin yok." : "Şu an sende ticket yok. Sağdan bir ticket'a cevap verince buraya gelir."}</div>}
            {shown.map(({ id, r, unread, mentions }) => {
                const ch = ChannelStore.getChannel(id);
                if (!ch) return null;
                const last = r.last;
                const urgent = isUrgent(r);
                return (
                    <div
                        key={id}
                        className={"vc-ticket-desk-mine-row" + (urgent ? " vc-ticket-urgent" : "")}
                        data-state={r.state}
                        data-by={r.by}
                        data-owner={r.owner}
                        data-selected={selected === id ? "1" : "0"}
                        data-checked={mode && sel.has(id) ? "1" : "0"}
                        data-unread={unread ? "1" : "0"}
                        data-handoff={r.handoff?.type}
                        data-claimed={r.claimed ? "1" : "0"}
                        data-mention={r.mentionActive ? "1" : "0"}
                        data-localpin={isLocalPinned(id) ? "1" : "0"}
                        role="button"
                        title={mode ? "Seç / seçimi kaldır" : stateLabel(r)}
                        onClick={() => mode ? toggleOne(id) : NavigationRouter.transitionTo(`/channels/${guildId}/${id}`)}
                        onContextMenu={e => openTicketMenu(e, ch)}
                        onMouseEnter={e => !mode && s.showCard !== false && setHover({ id, rect: (e.currentTarget as HTMLElement).getBoundingClientRect() })}
                        onMouseLeave={() => setHover(null)}
                    >
                        {mode && <input type="checkbox" className="vc-ticket-desk-mine-check" checked={sel.has(id)} onChange={() => toggleOne(id)} onClick={e => e.stopPropagation()} />}
                        {unread && <span className="vc-ticket-desk-mine-ndot" title="Yeni müşteri mesajı (okunmadı)" />}
                        <span className="vc-ticket-desk-mine-hash">#</span>
                        <span className="vc-ticket-desk-mine-name">
                            {(isPinnedTicket(ch) || isLocalPinned(id)) && "📌 "}{displayNameOf(ch)}
                            {localNameOf(id) && <span className="vc-ticket-desk-mine-orig" title="Gerçek kanal adı">{ch.name}</span>}
                        </span>
                        {r.claimed && <span className="vc-ticket-claimed" title="Devraldın — başka yetkiliden kendine çektin">🤝</span>}
                        {r.claimed && r.claimedFrom && mineTab === "claimed" && claimFrom === "all" && <span className="vc-ticket-claimed-from" title={`${r.claimedFrom} adlı yetkiliden devraldın`}>{r.claimedFrom}</span>}
                        {r.state === "closed" && (r.closedByBot || r.closedBotTag) && <span className="vc-ticket-botclose" title={r.closedBotTag ? "Ticket kapandıktan sonra bot bir mesaj attı (sayaç kapanışta kalır)" : "Kapanışı bot otomatik attı (yetkili eli değil)"}>bot</span>}
                        {r.noClose && <span className="vc-ticket-noclose" title="Korumalı: adı değiştirilmiş ya da 'kapatmayın' notu var — toplu/otomatik kapatma bu tickete dokunmaz">🛡️</span>}
                        {r.mentionActive && <span className="vc-ticket-desk-mine-ping" title="Etiketlendin — cevap verince gider">🔔</span>}
                        {mentions > 0 && <span className="vc-ticket-desk-mine-badge">{mentions}</span>}
                        {last && <span className="vc-ticket-time">{ago(last.ts, now)}</span>}
                        {last?.avatar
                            ? <span className="vc-ticket-avatar"><img src={last.avatar} alt="" /></span>
                            : null}
                        <span className="vc-ticket-desk-mine-acts" onClick={e => e.stopPropagation()}>
                            <span role="button" title="Boşa bırak: ticket sağdaki cevapsızlara düşer" onClick={() => releaseTicket(ch)}>↩</span>
                            <span role="button" title="Başka bir yetkiliye aktar" onClick={() => openTransferModal(ch)}>➡</span>
                        </span>
                    </div>
                );
            })}
            {hovered && hoveredCh && hover && <HoverCard r={hovered.r} rect={hover.rect} channelName={displayNameOf(hoveredCh)} />}
        </div>
    );
}

// ---- ticket aktarma / boşa bırakma

/** Boşa bırakma: kanala mesaj gitmez; yalnız senin paneline yerel olarak yansır. */
function doRelease(channelId: string) {
    setLocalHandoff(channelId, { type: "release", ts: Date.now() });
}

/** Aktarma: kanala mesaj gitmez; yalnız senin paneline yerel olarak yansır. */
function doTransfer(channelId: string, toId: string) {
    setLocalHandoff(channelId, { type: "transfer", to: toId, ts: Date.now() });
}

/** DEVRAL: başka staff'ın (ör. DC'den ayrılmış) aktif ticketlerini kendine çek. Kanala MESAJ GİTMEZ
 * (sadece senin panelin; devralan kişi uygulamayı kullanmasa da sorun olmaz), yerel & kalıcı. */
function bulkClaim(ids: string[], from?: string) {
    let n = 0;
    for (const id of ids) {
        if (!ChannelStore.getChannel(id)) continue;
        localHandoff.set(id, { type: "claim", ts: Date.now(), from });
        n++;
    }
    if (n) { scheduleLocalHOSave(); bump(); }
    return n;
}

/** Aktif ticketleri, o an sahibi olan BAŞKA staff'a göre grupla (devral sekmesi için). */
type StaffGroup = { name: string; uids: string[]; ids: string[]; avatar?: string; counts: Record<string, number>; };
function collectByStaff(guildId: string): StaffGroup[] {
    const map = new Map<string, StaffGroup>();
    const data: any = GuildChannelStore.getChannels(guildId);
    for (const entry of data?.SELECTABLE ?? []) {
        const ch = entry?.channel as Channel | undefined;
        if (!isTicketChannel(ch)) continue;
        const r = computeState(ch!);
        if (r.state === "unknown") continue;                          // yüklenmemiş
        if (r.state === "closed" && !r.closedByBot) continue;         // GERÇEKTEN kapatılan (staff eliyle) atlanır; bot "yanıt bekleniyor" uyarısı kapanma sayılmaz
        if (r.owner !== "other") continue;                            // sadece BAŞKA staff'ın aktif ticketleri
        if (isPinnedTicket(ch!)) continue;                            // sabit/önemli ticketler devralınmaz (üst yetkililerde kalır)
        const staffEv = r.history.find(h => h.kind === "staff" && !h.botClose); // bot kapanış mesajını yetkili sayma
        const name = r.lastStaff || staffEv?.name || "Yetkili";       // gerçek son yetkili (bot adı değil)
        let e = map.get(name);
        if (!e) map.set(name, e = { name, uids: [], ids: [], avatar: staffEv?.avatar, counts: {} });
        e.ids.push(ch!.id);
        if (r.lastStaffId && !e.uids.includes(r.lastStaffId)) e.uids.push(r.lastStaffId);
        e.counts[r.state] = (e.counts[r.state] ?? 0) + 1;             // renk/durum kırılımı
    }
    return [...map.values()].sort((a, b) => b.ids.length - a.ids.length);
}
// Devral'da isim altındaki renkli sayı rozetlerinin sırası + anlamı
const CLAIM_COUNT_ORDER: { k: string; label: string; }[] = [
    { k: "awaiting", label: "cevap bekliyor" },
    { k: "staff", label: "cevaplanmış, bekliyor" },
    { k: "button", label: "buton (kullanıcı/yetkili)" },
    { k: "mine", label: "sende" },
    { k: "none", label: "ilk yanıt yok" },
    { k: "closed", label: "bot kapanış uyarısı" },
];

/** Toplu boşa düşürme/aktarma — kanala mesaj gitmez. */
function bulkApply(ids: string[], type: "release" | "transfer", toId?: string) {
    for (const id of ids) {
        if (!ChannelStore.getChannel(id)) continue;
        setLocalHandoff(id, type === "release" ? { type: "release", ts: Date.now() } : { type: "transfer", to: toId, ts: Date.now() });
    }
}

function ReleaseModal({ props, channel, close }: { props: any; channel: Channel; close(): void; }) {
    const actions: any[] = [
        { text: "Vazgeç", variant: "secondary", onClick: () => close() },
        { text: "Boşa bırak", variant: "primary", onClick: () => { doRelease(channel.id); close(); } },
    ];
    return (
        <Modal {...props} title={`#${channel.name} boşa bırak`} actions={actions}>
            <div className="vc-ticket-transfer">
                <div className="vc-ticket-transfer-note">
                    Ticket yalnız senin panelinden düşüp Cevapsızlara gelir. Kanala mesaj gitmez; müşteri ve diğer yetkililer bir şey görmez.
                </div>
            </div>
        </Modal>
    );
}

function releaseTicket(channel: Channel) {
    let key: string | undefined;
    let done = false;
    const close = (props?: any) => {
        if (done) return;
        done = true;
        try { props?.onClose(); } catch { /* yoksay */ }
        if (key) closeModal(key);
    };
    key = openModal(props => <ErrorBoundary><ReleaseModal props={props} channel={channel} close={() => close(props)} /></ErrorBoundary>);
}

function LocalNameModal({ props, channel, close }: { props: any; channel: Channel; close(): void; }) {
    const [name, setName] = useState(localNameOf(channel.id));
    const save = () => { setLocalName(channel.id, name); close(); };
    const actions: any[] = [
        { text: "Vazgeç", variant: "secondary", onClick: () => close() },
        { text: "Kaydet", variant: "primary", onClick: save },
    ];
    return (
        <Modal {...props} title={`#${channel.name} — yerel ad`} actions={actions}>
            <div className="vc-ticket-transfer">
                <div className="vc-ticket-transfer-note">
                    Bu ad yalnızca senin panelinde görünür; sunucuda kanal adı değişmez. Boş bırakıp kaydedersen yerel ad kaldırılır.
                </div>
                <TextInput
                    placeholder="ör. iade-önemli"
                    value={name}
                    onChange={setName}
                    autoFocus
                    onKeyDown={(ev: any) => { if (ev.key === "Enter") save(); }}
                />
            </div>
        </Modal>
    );
}

function openLocalNameModal(channel: Channel) {
    let key: string | undefined;
    let done = false;
    const close = (props?: any) => {
        if (done) return;
        done = true;
        try { props?.onClose(); } catch { /* yoksay */ }
        if (key) closeModal(key);
    };
    key = openModal(props => <ErrorBoundary><LocalNameModal props={props} channel={channel} close={() => close(props)} /></ErrorBoundary>);
}

function AddQuickChannelModal({ props, close, guildId }: { props: any; close(): void; guildId: string; }) {
    const [name, setName] = useState("");
    const [label, setLabel] = useState("");
    const q = name.trim().toLowerCase().replace(/^#/, "");
    const matches = q ? guildChannelList(guildId).filter(c => c.name.toLowerCase().includes(q)).slice(0, 8) : [];
    const add = (chName: string) => { const n = chName.trim(); if (n) { addQuickChannel(label, n); close(); } };
    const actions: any[] = [
        { text: "Vazgeç", variant: "secondary", onClick: () => close() },
        { text: "Ekle", variant: "primary", onClick: () => add(name) },
    ];
    return (
        <Modal {...props} title="Hızlı erişim kanalı ekle" actions={actions}>
            <div className="vc-ticket-transfer">
                <div className="vc-ticket-transfer-note">
                    Kanal adını yazmaya başla, aşağıda eşleşen kanallar listelenir — birine tıklayınca eklenir. Özel etiket istiyorsan önce "Etiket"i yaz.
                </div>
                <div style={{ fontSize: 12, fontWeight: 700, margin: "6px 0 2px" }}>Etiket (isteğe bağlı)</div>
                <TextInput placeholder="ör. Çözüm Merkezi (boşsa # kanal-adı görünür)" value={label} onChange={setLabel} />
                <div style={{ fontSize: 12, fontWeight: 700, margin: "8px 0 2px" }}>Kanal adı</div>
                <TextInput placeholder="ör. çöz…" value={name} onChange={setName} autoFocus onKeyDown={(ev: any) => { if (ev.key === "Enter") add(matches.length === 1 ? matches[0].name : name); }} />
                {q && (
                    <div className="vc-ticket-qc-suggest">
                        {matches.length === 0 && <div className="vc-ticket-qc-suggest-empty">Eşleşen kanal yok</div>}
                        {matches.map(c => (
                            <button key={c.id} type="button" className="vc-ticket-qc-sugg" onClick={() => add(c.name)}>
                                <span className="vc-ticket-qc-sugg-hash">#</span>{c.name}
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </Modal>
    );
}

function openAddQuickChannelModal(guildId: string) {
    let key: string | undefined;
    let done = false;
    const close = (props?: any) => {
        if (done) return;
        done = true;
        try { props?.onClose(); } catch { /* yoksay */ }
        if (key) closeModal(key);
    };
    key = openModal(props => <ErrorBoundary><AddQuickChannelModal props={props} close={() => close(props)} guildId={guildId} /></ErrorBoundary>);
}

interface StaffRow { id: string; name: string; avatar?: string; status: string; }

function staffList(guildId: string): StaffRow[] {
    const me = UserStore.getCurrentUser()?.id;
    const ids: string[] = (GuildMemberStore as any).getMemberIds?.(guildId) ?? [];
    const rows: StaffRow[] = [];
    for (const id of ids) {
        if (id === me) continue;
        const u: any = UserStore.getUser(id);
        if (!u || u.bot || !isStaff(guildId, id)) continue;
        rows.push({
            id,
            name: memberName(guildId, id) ?? u.username,
            avatar: u.getAvatarURL?.(guildId, 32),
            status: (PresenceStore as any).getStatus?.(id) ?? "offline",
        });
    }
    const rank = (st: string) => st === "online" ? 0 : st === "idle" ? 1 : st === "dnd" ? 2 : 3;
    rows.sort((a, b) => rank(a.status) - rank(b.status) || a.name.localeCompare(b.name, "tr"));
    return rows;
}

function TransferModal({ props, channel, close }: { props: any; channel: Channel; close(): void; }) {
    const [q, setQ] = useState("");
    const [pick, setPick] = useState<StaffRow | null>(null);
    const all = staffList(channel.guild_id!);
    const qq = searchable(q);
    const list = qq ? all.filter(r => searchable(r.name).includes(qq)) : all;

    const actions: any[] = [
        { text: "Vazgeç", variant: "secondary", onClick: () => close() },
        {
            text: pick ? `${pick.name} yetkilisine aktar` : "Yetkili seç",
            variant: "primary",
            disabled: !pick,
            onClick: () => {
                if (!pick) return;
                doTransfer(channel.id, pick.id);
                close();
            },
        },
    ];

    return (
        <Modal {...props} title={`#${channel.name} aktar`} actions={actions}>
            <div className="vc-ticket-transfer">
                <TextInput placeholder="Yetkili ara…" value={q} onChange={setQ} autoFocus />
                <div className="vc-ticket-transfer-list">
                    {list.length === 0 && <div className="vc-ticket-desk-mine-empty">Yetkili bulunamadı (sadece Discord'un yüklediği üyeler listelenir).</div>}
                    {list.map(r => (
                        <div
                            key={r.id}
                            className="vc-ticket-transfer-row"
                            data-picked={pick?.id === r.id ? "1" : "0"}
                            role="button"
                            onClick={() => setPick(r)}
                        >
                            {r.avatar ? <img src={r.avatar} alt="" /> : <span className="vc-ticket-desk-voice-noav" />}
                            <span className="vc-ticket-transfer-dot" data-status={r.status} />
                            <span className="vc-ticket-transfer-name">{r.name}</span>
                        </div>
                    ))}
                </div>
                <div className="vc-ticket-transfer-note">
                    Ticket yalnız senin panelinden düşer. Kanala mesaj gitmez; müşteri ve seçtiğin yetkili bir şey görmez.
                </div>
            </div>
        </Modal>
    );
}

function openTransferModal(channel: Channel) {
    let key: string | undefined;
    let done = false;
    const close = (props?: any) => {
        if (done) return;
        done = true;
        try { props?.onClose(); } catch { /* yoksay */ }
        if (key) closeModal(key);
    };
    key = openModal(props => <ErrorBoundary><TransferModal props={props} channel={channel} close={() => close(props)} /></ErrorBoundary>);
}

function BulkTransferModal({ props, guildId, ids, close }: { props: any; guildId: string; ids: string[]; close(): void; }) {
    const [q, setQ] = useState("");
    const [pick, setPick] = useState<StaffRow | null>(null);
    const all = staffList(guildId);
    const qq = searchable(q);
    const list = qq ? all.filter(r => searchable(r.name).includes(qq)) : all;

    const actions: any[] = [
        { text: "Vazgeç", variant: "secondary", onClick: () => close() },
        {
            text: pick ? `${ids.length} ticketi ${pick.name} yetkilisine aktar` : "Yetkili seç",
            variant: "primary",
            disabled: !pick,
            onClick: () => {
                if (!pick) return;
                bulkApply(ids, "transfer", pick.id);
                close();
            },
        },
    ];

    return (
        <Modal {...props} title={`${ids.length} ticketi aktar`} actions={actions}>
            <div className="vc-ticket-transfer">
                <TextInput placeholder="Yetkili ara…" value={q} onChange={setQ} autoFocus />
                <div className="vc-ticket-transfer-list">
                    {list.length === 0 && <div className="vc-ticket-desk-mine-empty">Yetkili bulunamadı (sadece Discord'un yüklediği üyeler listelenir).</div>}
                    {list.map(r => (
                        <div
                            key={r.id}
                            className="vc-ticket-transfer-row"
                            data-picked={pick?.id === r.id ? "1" : "0"}
                            role="button"
                            onClick={() => setPick(r)}
                        >
                            {r.avatar ? <img src={r.avatar} alt="" /> : <span className="vc-ticket-desk-voice-noav" />}
                            <span className="vc-ticket-transfer-dot" data-status={r.status} />
                            <span className="vc-ticket-transfer-name">{r.name}</span>
                        </div>
                    ))}
                </div>
                <div className="vc-ticket-transfer-note">
                    Ticketler yalnız senin panelinden düşer. Kanala mesaj gitmez; müşteri ve seçtiğin yetkili bir şey görmez.
                </div>
            </div>
        </Modal>
    );
}

function openBulkTransferModal(guildId: string, ids: string[]) {
    let key: string | undefined;
    let done = false;
    const close = (props?: any) => {
        if (done) return;
        done = true;
        try { props?.onClose(); } catch { /* yoksay */ }
        if (key) closeModal(key);
    };
    key = openModal(props => <ErrorBoundary><BulkTransferModal props={props} guildId={guildId} ids={ids} close={() => close(props)} /></ErrorBoundary>);
}

function TicketActionItems(channel: Channel) {
    return [
        <Menu.MenuItem key="rel" id="vc-ticket-release" label="Ticket'ı boşa bırak (sağa düşür)" action={() => releaseTicket(channel)} />,
        <Menu.MenuItem key="tr" id="vc-ticket-transfer" label="Ticket'ı başka yetkiliye aktar…" action={() => openTransferModal(channel)} />,
        <Menu.MenuItem key="cl" id="vc-ticket-close" label="🔒 Ticket'ı kapat (Close)" color="danger" action={() => closeTicket(channel)} />,
    ];
}

function openTicketMenu(e: any, channel: Channel) {
    e.preventDefault();
    ContextMenuApi.openContextMenu(e, () => (
        <Menu.Menu navId="vc-ticket-actions" onClose={ContextMenuApi.closeContextMenu} aria-label="Ticket işlemleri">
            {TicketActionItems(channel)}
            <Menu.MenuSeparator />
            <Menu.MenuItem
                id="vc-ticket-localpin"
                label={isLocalPinned(channel.id) ? "📌 Sabitlemeyi kaldır (yerel)" : "📌 Sabitle (sadece bende)"}
                action={() => toggleLocalPin(channel.id)}
            />
            <Menu.MenuItem
                id="vc-ticket-localname"
                label={localNameOf(channel.id) ? "✎ Yerel adı değiştir…" : "✎ Yerel ad ver… (sadece bende)"}
                action={() => openLocalNameModal(channel)}
            />
            {localNameOf(channel.id)
                ? (
                    <Menu.MenuItem
                        id="vc-ticket-localname-clear"
                        color="danger"
                        label="Yerel adı kaldır"
                        action={() => setLocalName(channel.id, "")}
                    />
                )
                : null}
            <Menu.MenuSeparator />
            <Menu.MenuItem id="vc-ticket-open" label="Ticket'a git" action={() => NavigationRouter.transitionTo(`/channels/${channel.guild_id}/${channel.id}`)} />
        </Menu.Menu>
    ));
}

let voiceHost: HTMLDivElement | null = null;
let voiceRoot: ReturnType<typeof createRoot> | null = null;

/** Kanal listesinin içinde, sunucu afişi/takviye çubuğunun altına ve ilk kanalın üstüne yerleştir;
 *  Discord listeyi yeniden çizerse tekrar yerine koy. */
/**
 * Masa listesi (ses kutusu + senin ticketlerin) Discord'un kanal listesinin YANINDA, kendi kaydırma alanında durur;
 * Discord'un listesi masada gizlenir. (Eskiden listenin içindeydi: tıklayınca Discord listeyi gizli kanala
 * kaydırıyor, biz geri alıyorduk -> ticket çokken liste göz kırpıyordu.)
 */
function placeVoiceBox() {
    const channels = document.getElementById("channels");
    const parent = channels?.parentElement;
    if (!channels || !parent) return;
    if (!voiceHost) {
        voiceHost = document.createElement("div");
        voiceHost.id = "vc-ticket-desk-voice-root";
        voiceRoot = createRoot(voiceHost);
        voiceRoot.render(<ErrorBoundary noop><DeskVoice /><DeskMine /></ErrorBoundary>);
    }
    if (voiceHost.parentElement !== parent || voiceHost.nextElementSibling !== channels) parent.insertBefore(voiceHost, channels);
    // Kaydırma alanı: kenar çubuğunun altına kadar (üst kutu esnek kutu değilse de çalışsın)
    const avail = Math.floor(parent.getBoundingClientRect().bottom - voiceHost.getBoundingClientRect().top);
    if (avail > 100) voiceHost.style.maxHeight = avail + "px";
}

function removeVoiceBox() {
    voiceRoot?.unmount();
    voiceHost?.remove();
    voiceRoot = null;
    voiceHost = null;
}

/** Masada Discord'un kendi kanal satırları gizli, solda sadece bizim kutularımız var: liste içeriği kadar kısa olsun. */
function updateDeskCompact(guildId: string | null) {
    const root = document.documentElement;
    if (guildId && deskActive(guildId)) root.dataset.vcTicketDeskCompact = "1";
    else delete root.dataset.vcTicketDeskCompact;
}

let panelHost: HTMLDivElement | null = null;
let panelRoot: ReturnType<typeof createRoot> | null = null;

function mountPanel() {
    if (panelRoot) return;
    panelHost = document.createElement("div");
    panelHost.id = "vc-ticket-desk-root";
    document.body.appendChild(panelHost);
    panelRoot = createRoot(panelHost);
    panelRoot.render(<ErrorBoundary noop><DeskPanel /></ErrorBoundary>);
}

function unmountPanel() {
    panelRoot?.unmount();
    panelHost?.remove();
    panelRoot = null;
    panelHost = null;
}

let tickTimer: ReturnType<typeof setInterval> | null = null;
let counterInterval: ReturnType<typeof setInterval> | null = null;

function scanGuildTickets() {
    try {
        const cand: string[] = [];
        for (const guild of Object.values(GuildStore.getGuilds())) {
            if (!isGuildEnabled(guild.id)) continue;
            const data: any = GuildChannelStore.getChannels(guild.id);
            for (const entry of data?.SELECTABLE ?? []) {
                const ch = entry?.channel as Channel | undefined;
                if (isTicketChannel(ch) && !storeMessages(ch.id) && !fresh.has(ch.id)) cand.push(ch!.id);
            }
        }
        // En yeni ticketler ÖNCE çekilsin: kendi aktif ticketlerin genelde en yenilerden olduğu için
        // reload sonrası sol "Senin ticketlerin" listende birkaç saniyede belirir (tümünü beklemez).
        cand.sort((a, b) => snowflakeTime(b) - snowflakeTime(a));
        for (const id of cand) enqueue(id);
    } catch {
        // kanal listesi render olunca yine sıraya girer
    }
}

// =================================================================
// OTOMATİK KAPATMA: /close sonrası -> Transcript al -> onayı BEKLE -> Delete
// GÜVENLİK KURALI: "Transcript saved" onayı DOĞRULANMADAN asla silme yapılmaz.
// İki ayrı anahtar (ikisi de varsayılan KAPALI): önce transcript test edilir,
// güvenilince otomatik silme açılır.
// =================================================================
interface TtPending { messageId: string; appId: string; flags: number; guildId: string; deleteCid?: string; timer: any; }
const ttLock = new Set<string>();            // dizisi başlamış kanallar (tekrar tetiklenmesin)
const ttPending = new Map<string, TtPending>(); // transcript atıldı, "saved" onayı bekleniyor

// Mesajdaki tüm düğmeler: klasik satırlar ve yeni tip kartlar (components v2: container/section
// içinde iç içe satırlar, section'ın yanındaki "accessory" düğmesi) dahil.
function ttAllButtons(message: any): any[] {
    const out: any[] = [];
    const walk = (x: any, depth: number) => {
        if (!x || typeof x !== "object" || depth > 8) return;
        if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return; }
        if (x.type === 2 && typeof x.custom_id === "string") { out.push(x); return; }
        walk(x.components, depth + 1);
        walk(x.accessory, depth + 1);
    };
    walk(message?.components, 0);
    return out;
}

function ttButtons(message: any): { transcript?: string; del?: string; } {
    const out: { transcript?: string; del?: string; } = {};
    const tLbl = simplify(settings.store.ttTranscriptLabel || "Transcript");
    const dLbl = simplify(settings.store.ttDeleteLabel || "Delete");
    for (const c of ttAllButtons(message)) {
        const lbl = simplify(String(c.label ?? ""));
        if (!lbl) continue;
        if (!out.transcript && tLbl && lbl.includes(tLbl)) out.transcript = c.custom_id;
        if (!out.del && dLbl && lbl.includes(dLbl)) out.del = c.custom_id;
    }
    return out;
}

function ttNonce(): string {
    return (BigInt(Date.now() - 1420070400000) << 22n).toString();
}

// Discord'un REST hatası bir Error değil, { status, body } nesnesi olarak gelir: "undefined" yerine okunur metin üret.
function ttErrText(e: any): string {
    const status = Number(e?.status) || 0;
    const msg = e?.body?.message ?? e?.text ?? e?.message;
    if (status === 429) return "Discord hız sınırı (429)" + (msg ? ": " + msg : "");
    if (status && msg) return "HTTP " + status + ": " + msg;
    if (status) return "HTTP " + status;
    if (msg) return String(msg);
    return typeof e === "string" ? e : "bilinmeyen hata (ağ bağlantısı?)";
}

// 429'da Discord'un istediği bekleme (sn -> ms). Gövde ya da başlıktan okunur, yoksa artan bekleme.
function ttRetryAfterMs(e: any, attempt: number): number {
    const sec = Number(e?.body?.retry_after ?? e?.headers?.["retry-after"]);
    const base = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 2000 * (attempt + 1);
    return base + 250 + Math.floor(Math.random() * 500);
}

// TÜM düğme basmaları (toplu temizlik, toplu kapatma, otomatik kapatma) TEK sıradan ve aralıklı geçer.
// Böylece aynı anda çalışan akışlar bota üst üste yüklenip 429'a düşmez.
const TT_CLICK_GAP = 1200;
const TT_MAX_WAIT = 60000; // Discord bundan uzun bekletirse vazgeç ve nedeni bildir
let ttClickChain: Promise<unknown> = Promise.resolve();
let ttLastClick = 0;

// Dönüş: başarılı isteğin nonce'u (bot yanıtını / etkileşim sonucunu eşleştirmek için)
function ttClick(channelId: string, guildId: string, messageId: string, appId: string, flags: number, customId: string): Promise<string> {
    const run = ttClickChain.then(() => ttClickNow(channelId, guildId, messageId, appId, flags, customId));
    ttClickChain = run.catch(() => { /* sıra hatada da ilerlesin */ });
    return run;
}

async function ttClickNow(channelId: string, guildId: string, messageId: string, appId: string, flags: number, customId: string): Promise<string> {
    for (let attempt = 0; ; attempt++) {
        const wait = ttLastClick + TT_CLICK_GAP - Date.now();
        if (wait > 0) await ttSleep(wait);
        ttLastClick = Date.now();
        const sid = AuthenticationStore?.getSessionId?.(); // yeniden bağlanınca değişebilir: her denemede oku
        if (!sid) throw new Error("oturum (session) bulunamadı");
        const nonce = ttNonce();
        try {
            await RestAPI.post({
                url: "/interactions",
                body: {
                    type: 3, // MESSAGE_COMPONENT (düğmeye basma)
                    nonce,
                    guild_id: guildId,
                    channel_id: channelId,
                    message_flags: flags ?? 0,
                    message_id: messageId,
                    application_id: appId,
                    session_id: sid,
                    data: { component_type: 2, custom_id: customId }
                }
            });
            return nonce;
        } catch (e: any) {
            const status = Number(e?.status) || 0;
            if (status === 429 && attempt < 6) {
                const ms = ttRetryAfterMs(e, attempt);
                if (ms > TT_MAX_WAIT) throw new Error("Discord hız sınırı: " + Math.ceil(ms / 1000) + " sn beklenmesi istendi, sonra tekrar dene");
                ttLastClick = Date.now() + ms; // döngü başı bu kadar bekler; sıradaki diğer basmalar da
                continue;
            }
            // Geçici sunucu / ağ hatası: birkaç kez artan aralıkla dene
            if ((status >= 500 || !status) && attempt < 2) { await ttSleep(1500 * (attempt + 1)); continue; }
            throw new Error(ttErrText(e));
        }
    }
}

// Belirli bir kanalda koşulu sağlayan mesajı bekler. Gateway olayları (yeni mesaj, düzenleme,
// sana özel/ephemeral mesaj) anında yakalanır; REST'ten görünmeyen onaylar da böylece kaçmaz.
// poll: yedek kontrol (REST ya da yerel store), pollMs aralıkla çağrılır.
interface TtWaiter { channelId: string; pred(m: any): boolean; done(m: any): void; }
const ttWaiters = new Set<TtWaiter>();

function ttFeed(message: any) {
    if (!ttWaiters.size || !message?.channel_id) return;
    for (const w of [...ttWaiters]) {
        if (w.channelId !== message.channel_id) continue;
        let ok = false;
        try { ok = w.pred(message); } catch { /* yut */ }
        if (ok) w.done(message);
    }
}

function ttWait(channelId: string, pred: (m: any) => boolean, timeoutMs: number, poll?: () => any, pollMs = 5000): Promise<any | null> {
    return new Promise(resolve => {
        let finished = false;
        let polling = false;
        let lastPoll = Date.now();
        const finish = (m: any) => {
            if (finished) return;
            finished = true;
            ttWaiters.delete(w);
            clearTimeout(to);
            clearInterval(iv);
            resolve(m);
        };
        const w: TtWaiter = { channelId, pred, done: finish };
        ttWaiters.add(w);
        const to = setTimeout(() => finish(null), timeoutMs);
        const iv = setInterval(async () => {
            if (ttBatch.running && ttBatch.cancel) return finish(null);
            if (!poll || polling || Date.now() - lastPoll < pollMs) return;
            polling = true;
            try { const m = await poll(); if (m) finish(m); } catch { /* yut */ }
            lastPoll = Date.now();
            polling = false;
        }, 500);
    });
}

function ttStop(channelId: string, title: string, body: string) {
    const p = ttPending.get(channelId);
    if (p?.timer) clearTimeout(p.timer);
    ttPending.delete(channelId);
    ttLock.delete(channelId);
    try { Alerts.show({ title, body }); } catch { /* yut */ }
}

// Transcript "saved" onayını kontrol eder. Onay gelirse (ve silme açıksa) ancak o zaman siler.
// Onay hem yeni mesaj (CREATE) hem panel düzenlemesi (UPDATE) olarak gelebilir.
async function ttConfirm(channelId: string, message: any) {
    const pend = ttPending.get(channelId);
    if (!pend) return;
    if (message?.author && message.author.bot === false) return; // kullanıcı yazısı değil, bot
    const phrase = simplify(settings.store.ttTranscriptSavedPhrase || "transcript saved to");
    if (!phrase || !messageFullText(message).includes(phrase)) return;

    if (pend.timer) clearTimeout(pend.timer);
    ttPending.delete(channelId); // tekrar-girişi engelle (await'tan ÖNCE)

    if (!(settings.store.ticketAutoDelete === true && pend.deleteCid)) {
        ttLock.delete(channelId);
        Alerts.show({
            title: "✅ Transcript alındı",
            body: settings.store.ticketAutoDelete === true
                ? "Silme düğmesi bulunamadı — ticket SİLİNMEDİ."
                : "Transcript kaydedildi. Otomatik SİLME kapalı olduğu için ticket silinmedi.\n(Silmeyi açmak için Ayarlar → 'Otomatik SİL'.)"
        });
        return;
    }

    // YEDEK (Ticket Tool dosyası) -> alınamazsa SİLME
    if (settings.store.ttBackupBeforeDelete !== false) {
        const ch = ChannelStore.getChannel(channelId);
        const name = ch?.name || channelId;
        await ttSleep(800);
        const saved = await ttBackup(pend.guildId, name, message);
        if (!saved) {
            ttLock.delete(channelId);
            Alerts.show({ title: "⚠️ Yedek alınamadı — silinmedi", body: "#" + name + " için transcript yerel yedeği alınamadı, ticket SİLİNMEDİ.\nElle kontrol et (Masaüstü\\ticket-yedek)." });
            return;
        }
    }

    // ONAY + YEDEK tamam -> ancak ŞİMDİ silinebilir
    ttClick(channelId, pend.guildId, pend.messageId, pend.appId, pend.flags, pend.deleteCid)
        .then(() => ttLock.delete(channelId))
        .catch(e => ttStop(channelId, "⚠️ Silme gönderilemedi", "Transcript alındı ama DELETE isteği başarısız: " + (e?.message ?? e) + "\nKanal SİLİNMEDİ, elle kontrol et."));
}

function autoCloseOnEdit(message: any) {
    if (settings.store.ticketAutoClose !== true) return;
    const channelId = message?.channel_id;
    if (channelId && ttPending.has(channelId)) ttConfirm(channelId, message);
}

// Kapanışta Ticket Tool genelde İKİ ayrı mesaj atar: biri "Ticket Closed by @sen" (seni etiketler,
// düğme yok), diğeri "Support team ticket controls" (Transcript/Delete düğmeleri var, etiket yok).
// Bu yüzden iki sinyali AYRI yakalayıp eşleştiriyoruz (sıra ve tek/çift mesaj önemsiz).
const ttMyClose = new Map<string, number>();   // kanalda SEN kapattın (kısa ömürlü sinyal)
interface TtPanel { messageId: string; appId: string; flags: number; transcript: string; del?: string; ts: number; }
const ttPanel = new Map<string, TtPanel>();    // kapanış panelini (Transcript düğmesi) gördük
const TT_SIGNAL_TTL = 120000;                  // iki sinyal en fazla 2 dk arayla gelmeli

function ttMaybeStart(channelId: string, guildId: string) {
    if (ttLock.has(channelId) || ttPending.has(channelId)) return;
    const mc = ttMyClose.get(channelId);
    const panel = ttPanel.get(channelId);
    if (mc == null || !panel) return;
    const now = Date.now();
    if (now - mc > TT_SIGNAL_TTL || now - panel.ts > TT_SIGNAL_TTL) return;
    // İKİ SİNYAL de var (sen kapattın + panel geldi) -> transcript dizisini başlat
    ttMyClose.delete(channelId);
    ttPanel.delete(channelId);
    ttLock.add(channelId);
    ttClick(channelId, guildId, panel.messageId, panel.appId, panel.flags, panel.transcript)
        .then(() => {
            const sec = Math.max(5, Number(settings.store.ttTimeoutSec) || 25);
            const timer = setTimeout(
                () => ttStop(channelId, "⚠️ Otomatik kapatma durdu", "Transcript onayı " + sec + " sn içinde gelmedi.\nKanal SİLİNMEDİ — transcript'i ve ticketi elle kontrol et."),
                sec * 1000
            );
            ttPending.set(channelId, { messageId: panel.messageId, appId: panel.appId, flags: panel.flags, guildId, deleteCid: panel.del, timer });
        })
        .catch(e => {
            ttLock.delete(channelId);
            Alerts.show({ title: "⚠️ Transcript gönderilemedi", body: "Otomatik kapatma başlayamadı: " + (e?.message ?? e) });
        });
}

function autoCloseOnMessage(message: any) {
    if (settings.store.ticketAutoClose !== true) return;         // ana anahtar KAPALI ise hiçbir şey yapma
    const channelId = message?.channel_id;
    if (!channelId) return;
    const ch = ChannelStore.getChannel(channelId);
    if (!ch || !isGuildEnabled((ch as any).guild_id)) return;
    // /close sonrası kanal "closed-26030" olarak yeniden adlandırılır (artık "ticket-" ile başlamaz);
    // kapanış panelini kaçırmamak için "closed-" kanallarını da kabul et.
    const closedPref = (settings.store.ttClosedPrefix || "closed").toLowerCase();
    if (!isTicketChannel(ch) && !(closedPref && (ch.name || "").toLowerCase().startsWith(closedPref))) return;
    const me = UserStore.getCurrentUser()?.id;
    if (!me) return;
    const isBot = !!message?.author?.bot;

    // 1) Onay bekliyor muyuz? "Transcript saved to ..."
    if (ttPending.has(channelId)) { if (isBot) ttConfirm(channelId, message); return; }
    if (ttLock.has(channelId)) return;
    if (!isBot) return;
    const guildId = (ch as any).guild_id;

    // Sinyal A — "SEN kapattın": panel seni etiketler ("Ticket Closed by @sen"),
    // /close'u sen çalıştırdın (interaction) ya da sana özel (ephemeral) "Ticket Closed" mesajı.
    const im = message?.interaction_metadata?.user?.id ?? message?.interaction?.user?.id;
    const mentionMe = Array.isArray(message?.mentions) && message.mentions.some((u: any) => (u?.id ?? u) === me);
    const ephemeralClosed = ((message?.flags ?? 0) & 64) !== 0 && simplify(messageFullText(message) + " " + (message?.content ?? "")).includes("closed");
    if ((im && im === me) || mentionMe || ephemeralClosed) ttMyClose.set(channelId, Date.now());

    // Sinyal B — "kapanış paneli": Transcript (ve varsa Delete) düğmesi olan mesaj.
    const btns = ttButtons(message);
    if (btns.transcript) ttPanel.set(channelId, { messageId: message.id, appId: message.author.id, flags: message?.flags ?? 0, transcript: btns.transcript, del: btns.del, ts: Date.now() });

    // İki sinyal de geldiyse başlat (mesajlar ayrı ayrı veya tek mesajda gelebilir, sıra önemsiz)
    ttMaybeStart(channelId, guildId);
}

// =================================================================
// TOPLU TEMİZLİK: yoğunlukta biriken tüm "closed-" kanallarını TEK TEK
// (sırayla, aralıklı) güvenle kapatır. GÜVENLİK: her kanal ya zaten
// transcript'li olduğu DOĞRULANINCA ya da yeni transcript alınıp "saved"
// onayı GÖRÜLÜNCE silinir; onay yoksa SİLİNMEZ, atlanır. Bot şişmesin diye
// kanallar arası bekleme + 429'da geri çekilme var; asla paralel çalışmaz.
// =================================================================
// ---- YEREL YEDEK (silmeden önce Ticket Tool transcript dosyasını diske indir) ----
const Native = VencordNative.pluginHelpers.TicketReplied as PluginNative<typeof import("./native")>;

// Güncelleme kontrolü açılışta yapılır; ayarda aralık yazılıysa (varsayılan 0 = kapalı) o aralıkla tekrarlanır. Aynı sürüm için uyarı bir kez
// gösterilir; "Sonra" denirse UPDATE_REMIND_MS sonra yeniden hatırlatılır (her kontrolde rahatsız etmez).
const UPDATE_REMIND_MS = 4 * 3600_000;
let notifiedVersion = "";
let notifiedAt = 0;
let updating = false;
let updateTimer: ReturnType<typeof setInterval> | null = null;

function updateIntervalMs() {
    const min = Number(settings.store.updateCheckMinutes);
    if (!Number.isFinite(min) || min <= 0) return 0;      // 0 = aralıklı kontrol kapalı
    return Math.max(10, min) * 60_000;                     // GitHub sınırı için en az 10 dk
}

/** Vencord varsayılanı diske yazdığı için eski kullanıcılarda 30 kayıtlı: bir kez yeni varsayılana (0) çeker. Elle yazılmış başka değere dokunmaz. */
function migrateUpdateCheckDefault() {
    if (settings.store.updateCheckMigrated) return;
    if (Number(settings.store.updateCheckMinutes) === 30) settings.store.updateCheckMinutes = 0;
    settings.store.updateCheckMigrated = true;
}

// Dakikada bir bakılır, ayar her seferinde yeniden okunur: aralık değişince yeniden başlatma gerekmez
let lastUpdateCheck = 0;
function scheduleUpdateChecks() {
    if (updateTimer) clearInterval(updateTimer);
    lastUpdateCheck = Date.now();
    updateTimer = setInterval(() => {
        const ms = updateIntervalMs();
        if (ms && Date.now() - lastUpdateCheck >= ms) void notifyTicketUpdate();
    }, 60_000);
}

async function notifyTicketUpdate() {
    if (updating) return;
    lastUpdateCheck = Date.now();
    try {
        const info = await Native.checkPluginUpdate({ currentVersion: PLUGIN_VERSION });
        if (!info?.newer) return;
        if (info.remoteVersion === notifiedVersion && Date.now() - notifiedAt < UPDATE_REMIND_MS) return;
        notifiedVersion = info.remoteVersion;
        notifiedAt = Date.now();
        Alerts.show({
            title: "⬆️ TicketReplied güncellemesi var",
            body: `Yeni sürüm ${info.remoteVersion} hazır (kurulu: ${info.currentVersion}).`
                + (info.notes ? `\n\nYenilikler:\n${info.notes}` : "")
                + "\n\n\"Şimdi güncelle\" dersen indirilip derlenir ve Discord kendiliğinden yeniden başlar (1-2 dakika).",
            confirmText: "Şimdi güncelle",
            cancelText: "Sonra",
            onConfirm: () => { void updateNow(); }
        });
    } catch { /* ağ yoksa sessiz geç */ }
}

async function updateNow() {
    if (updating) return;
    updating = true;
    showToast({ text: "TicketReplied indiriliyor ve derleniyor… Discord'u kapatma.", variant: "default" });
    try {
        const res: any = await Native.installPluginUpdate({ currentVersion: PLUGIN_VERSION });
        if (!res?.ok) {
            updating = false;
            Alerts.show({ title: "Güncelleme yapılamadı", body: res?.reason === "already-latest" ? "Zaten güncel." : String(res?.detail ?? res?.reason ?? "bilinmeyen hata") });
            return;
        }
        showToast({ text: `TicketReplied ${res.remoteVersion} derlendi, Discord yeniden başlatılıyor…`, variant: "success" });
        await Native.relaunchDiscord();
    } catch (e: any) {
        updating = false;
        Alerts.show({ title: "⚠️ Güncelleme başarısız", body: String(e?.message ?? e) + "\n\nAyarlar → TicketReplied üzerinden tekrar deneyebilirsin." });
    }
}

// Güncellemeden sonraki ilk açılışta bir kez "Yenilikler" gösterilir. İlk kurulumda gösterilmez
// (önceden kayıtlı sürüm yoksa ve eklentinin önbelleği de yoksa yeni kullanıcıdır).
async function showWhatsNew() {
    try {
        const last: string | undefined = await DataStore.get(LAST_VERSION_KEY);
        if (last === PLUGIN_VERSION) return;
        await DataStore.set(LAST_VERSION_KEY, PLUGIN_VERSION);
        const existingUser = last != null || (await DataStore.get(CACHE_KEY)) != null;
        if (!existingUser) return;
        await DataStore.set(UPDATED_AT_KEY, Date.now());
        await refreshUpdateMarks();
        Alerts.show({
            title: "🎉 TicketReplied güncellendi",
            body: (last ? `${last} → ` : "Yeni sürüm: ") + PLUGIN_VERSION
                + (PLUGIN_NOTES ? `\n\nYenilikler:\n${PLUGIN_NOTES}` : ""),
            confirmText: "Tamam"
        });
    } catch { /* yut */ }
}

function firstChannelMention(m: any): string | null {
    const c = typeof m?.content === "string" ? m.content : "";
    const mm = c.match(/<#(\d{15,21})>/);
    if (mm) return mm[1];
    const mc = m?.mention_channels?.[0]?.id ?? m?.mentionChannels?.[0]?.id;
    return mc ?? null;
}

async function ttTranscriptsChannelId(guildId: string, confirmMsg: any): Promise<string | null> {
    const fromMsg = firstChannelMention(confirmMsg);
    if (fromMsg) return fromMsg;
    try {
        const data: any = GuildChannelStore.getChannels(guildId);
        for (const entry of data?.SELECTABLE ?? []) {
            const c = entry?.channel;
            if (c && typeof c.name === "string" && c.name.toLowerCase().includes("transcript")) return c.id;
        }
    } catch { /* yut */ }
    return null;
}

// Ticket Tool transcript dosyasını (#transcripts kanalındaki .html eki) indirir.
// Başarılıysa kaydedilen yolu, bulamazsa null döner. Yedek alınamazsa ticket SİLİNMEZ.
// afterId verilirse (toplu temizlik) yalnız o andan SONRA gelen dosyalar aday olur: art arda işlenen
// kanallarda bir öncekinin transcript'i yanlışlıkla yedeklenip bu kanal silinmesin.
async function ttBackup(guildId: string, channelName: string, confirmMsg: any, afterId?: string): Promise<string | null> {
    try {
        const tcId = await ttTranscriptsChannelId(guildId, confirmMsg);
        if (!tcId) return null;
        const num = (channelName.match(/\d+/) || [])[0] || "";
        const dir = (settings.store.ttBackupDir || "").trim();
        const htmlOf = (m: any) => (m?.attachments ?? []).find((a: any) => /\.html?$/i.test(String(a?.filename ?? a?.name ?? "")));
        const isNew = (m: any) => !afterId || ttSnowGt(String(m?.id), afterId);
        const matches = (m: any) => {
            const h = htmlOf(m);
            if (!h?.url || !isNew(m)) return false;
            return !num || (String(h.filename ?? h.name ?? "") + " " + messageFullText(m)).includes(num);
        };
        let msgs = await ttFetchMessages(tcId, 20); // en yeni -> eski (az önce üretilen üstte)
        let hit = msgs.find(matches);
        if (!hit && afterId) {
            // Dosya henüz düşmemiş olabilir: #transcripts kanalına gelmesini bekle
            hit = await ttWait(tcId, matches, 10000, async () => (await ttFetchMessages(tcId, 10)).find(matches), 3000);
            if (!hit) {
                msgs = await ttFetchMessages(tcId, 20);
                hit = msgs.find(m => isNew(m) && htmlOf(m)?.url); // numara eşleşmedi: tıklamadan sonraki en yeni dosya
            }
        }
        if (!hit && !afterId) hit = msgs.find(m => htmlOf(m)?.url);
        const candidate: any = hit ? htmlOf(hit) : null;
        if (candidate?.url) {
            const fname = channelName + "__" + (candidate.filename ?? candidate.name ?? "transcript.html");
            const line = new Date().toISOString() + "  " + channelName + "  " + (candidate.filename ?? "");
            return await Native.saveTranscript({ url: candidate.url, dir, filename: fname, indexLine: line });
        }
        // .html eki yok: online transcript linkini kaydet (fallback)
        for (const m of msgs) {
            if (!isNew(m)) continue;
            const e = (m?.embeds ?? [])[0];
            const fieldUrl = (e?.fields ?? []).map((f: any) => String(f?.value ?? "")).join(" ").match(/https?:\/\/\S+/)?.[0];
            const url = e?.url || fieldUrl || (typeof m?.content === "string" ? (m.content.match(/https?:\/\/\S+transcript\S*/i)?.[0]) : null);
            if (url) { await Native.saveLink({ dir, line: new Date().toISOString() + "  " + channelName + "  " + url }); return "link:" + url; }
        }
        return null;
    } catch { return null; }
}

type TtResult = "ok" | "skipped" | "failed";
interface TtBatch { running: boolean; kind: "cleanup" | "close"; total: number; done: number; ok: number; skipped: number; failed: number; current: string; cancel: boolean; notes: string[]; }
const ttBatch: TtBatch = { running: false, kind: "cleanup", total: 0, done: 0, ok: 0, skipped: 0, failed: 0, current: "", cancel: false, notes: [] };
function ttSleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }
function ttSnowGt(a: string, b: string) { try { return BigInt(a) > BigInt(b); } catch { return a > b; } }
function ttSnowAt(ms: number) { return (BigInt(Math.max(0, ms - 1420070400000)) << 22n).toString(); }

// Son atlanma/hata nedeni (tekli işlemde kullanıcıya gösterilir, toplu işlemde özete eklenir)
let ttLastWhy = "";
function ttNote(name: string, why: string) {
    ttLastWhy = why;
    if (ttBatch.running && ttBatch.notes.length < 8) ttBatch.notes.push("#" + name + ": " + why);
}

function ttClosedPrefix() { return (settings.store.ttClosedPrefix || "closed").toLowerCase(); }

function closedChannels(guildId: string): Channel[] {
    try {
        const pref = ttClosedPrefix();
        if (!pref) return [];
        const data: any = GuildChannelStore.getChannels(guildId);
        const out: Channel[] = [];
        for (const entry of data?.SELECTABLE ?? []) {
            const c = entry?.channel;
            if (c && typeof c.name === "string" && c.name.toLowerCase().startsWith(pref)) out.push(c);
        }
        return out;
    } catch { return []; }
}

function countClosed(guildId: string): number {
    return closedChannels(guildId).length;
}

async function ttFetchMessages(channelId: string, limit: number, query: Record<string, string> = {}, depth = 0): Promise<any[]> {
    const res: any = await RestAPI.get({ url: `/channels/${channelId}/messages`, query: { limit, ...query }, retries: 2 }).catch((e: any) => e);
    if (res?.status === 429 && depth < 5) { await ttSleep(Math.min(ttRetryAfterMs(res, depth), TT_MAX_WAIT)); return ttFetchMessages(channelId, limit, query, depth + 1); }
    // Sessizce [] dönmek "panel bulunamadı" gibi yanlış bir nedene yol açıyordu: gerçek hatayı bildir
    if (!Array.isArray(res?.body)) throw new Error("mesajlar alınamadı: " + ttErrText(res));
    return res.body;
}

// Tek bir closed kanalı güvenle temizle.
async function ttCleanupOne(channelId: string, guildId: string): Promise<TtResult> {
    const name = ChannelStore.getChannel(channelId)?.name || channelId;
    ttLock.add(channelId); // tekli otomatik kapatma akışı bu kanala karışmasın
    try {
        const msgs = await ttFetchMessages(channelId, 50); // en yeni -> eski
        // Kapatma paneli: Transcript (ve Delete) düğmeleri olan bot mesajı
        let panelMsg: any = null; let btns: { transcript?: string; del?: string; } = {};
        for (const m of msgs) {
            const b = ttButtons(m);
            if (b.transcript) { panelMsg = m; btns = b; break; }
        }
        if (!panelMsg || !btns.del) { ttNote(name, "Transcript/Delete paneli bulunamadı"); return "skipped"; }
        const appId = panelMsg.author?.id;
        const flags = panelMsg.flags ?? 0;
        const phrase = simplify(settings.store.ttTranscriptSavedPhrase || "transcript saved to");
        const sinceId = msgs[0]?.id ?? "0";
        const clickAt = Date.now();
        // Onay: tıklamadan SONRA gelen yeni bot mesajı ya da panelin tıklamadan sonraki düzenlemesi
        const isConfirm = (m: any) => !(m?.author && m.author.bot === false)
            && !!phrase && messageFullText(m).includes(phrase)
            && (ttSnowGt(String(m?.id), String(sinceId)) || toMs(m?.edited_timestamp) >= clickAt - 2000);

        // TAZE transcript al ve "saved" onayını BEKLE. (Zaten alınmış olsa bile yeniden alınır:
        // hem onay doğrulanır hem #transcripts'te indirilecek güncel dosya en üstte olur.)
        await ttClick(channelId, guildId, panelMsg.id, appId, flags, btns.transcript!);
        const sec = Math.max(5, Number(settings.store.ttTimeoutSec) || 25);
        const confirmMsg = await ttWait(channelId, isConfirm, sec * 1000, async () => (await ttFetchMessages(channelId, 8)).find(isConfirm));
        if (ttBatch.cancel) return "skipped";
        if (!confirmMsg) { ttNote(name, "transcript onayı " + sec + " sn içinde gelmedi"); return "skipped"; } // ONAY YOK -> SİLME

        // YEDEK (Ticket Tool dosyası) -> alınamazsa SİLME
        if (settings.store.ttBackupBeforeDelete !== false) {
            const saved = await ttBackup(guildId, name, confirmMsg, ttSnowAt(clickAt - 1000));
            if (!saved) { ttNote(name, "yerel yedek alınamadı"); return "skipped"; } // yedek yok -> ticketi BIRAK
        }

        await ttClick(channelId, guildId, panelMsg.id, appId, flags, btns.del!); // onay+yedek var -> SİL
        return "ok";
    } catch (e) {
        ttNote(name, ttErrText(e));
        return "failed";
    } finally {
        ttLock.delete(channelId);
    }
}

// =================================================================
// TICKET KAPATMA: Ticket Tool'un "Close" düğmesine basar, "emin misin?" sorusu gelirse
// onu da onaylar. Kanal "closed-" olunca ya da kapanış paneli düşünce başarılı sayılır.
// =================================================================

// Bir etkileşimin (düğme basma) Discord tarafındaki sonucu: nonce ile eşleştirilir.
// Bot reddederse ya da pencere (modal) açarsa boşuna beklemeden nedeni bildirebilmek için.
interface TtIx { kind: "success" | "failure" | "modal"; text?: string; ts: number; }
const ttIx = new Map<string, TtIx>();
function ttIxSet(e: any, kind: TtIx["kind"], text?: string) {
    const nonce = e?.nonce ?? e?.interaction?.nonce;
    if (!nonce) return;
    const prev = ttIx.get(String(nonce));
    if (prev && prev.kind !== "success") return; // hata / modal bilgisi ezilmesin
    ttIx.set(String(nonce), { kind, text, ts: Date.now() });
    if (ttIx.size > 50) for (const [k, v] of ttIx) if (Date.now() - v.ts > 120000) ttIx.delete(k);
}

// Sade düğme yazısı: emoji ve işaretler atılır ("🔒 Close" -> "close")
function ttBtnLabel(c: any) {
    return simplify(String(c?.label ?? "")).replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();
}

const TT_REASON_WORDS = ["reason", "sebep", "sebeb", "neden"]; // "Kapatma Sebebi" de pencere açar

// Kapat düğmesi yazıları: ayardaki liste (virgülle) + her zaman "Close" ve "Kapat".
// Ticket Tool dili Türkçe olunca karşılama düğmesi "Close", onay sorusundaki düğme "KAPAT" olabiliyor.
function ttCloseLabels(): string[] {
    const list = (settings.store.ttCloseLabel || "").split(/[,;\n]/).map(l => ttBtnLabel({ label: l }));
    return [...new Set([...list, "close", "kapat"].filter(Boolean))];
}

function ttCloseButton(m: any): { cid: string; exact: boolean; label: string; } | null {
    const wants = ttCloseLabels();
    let loose: { cid: string; exact: boolean; label: string; } | null = null;
    let reason: { cid: string; exact: boolean; label: string; } | null = null;
    for (const c of ttAllButtons(m)) {
        const lbl = ttBtnLabel(c);
        if (wants.includes(lbl)) return { cid: c.custom_id, exact: true, label: String(c.label ?? "") };
        if (!wants.some(w => lbl.includes(w))) continue;
        const hit = { cid: c.custom_id, exact: false, label: String(c.label ?? "") };
        // "Close With Reason" pencere açar: yalnız başka seçenek yoksa
        if (TT_REASON_WORDS.some(w => lbl.includes(w))) reason ??= hit; else loose ??= hit;
    }
    return loose ?? reason;
}

function ttLooksClosed(m: any) {
    if (ttButtons(m).transcript) return true;
    const t = messageFullText(m);
    return t.includes("ticket closed") || t.includes("closed by") || t.includes("kapatıldı");
}

function ttShort(t: string, n = 70) {
    const s = (t || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
}

async function ttCloseOne(channelId: string, guildId: string): Promise<TtResult> {
    ttLastWhy = "";
    const ch = ChannelStore.getChannel(channelId);
    const name = ch?.name || channelId;
    const pref = ttClosedPrefix();
    const isClosedNow = () => !!pref && (ChannelStore.getChannel(channelId)?.name || "").toLowerCase().startsWith(pref);
    if (!ch) { ttNote(name, "kanal bulunamadı"); return "skipped"; }
    if (isClosedNow()) { ttNote(name, "zaten kapalı"); return "skipped"; }
    try {
        // Close düğmesi genelde ticketin İLK (karşılama) mesajında olur; yoksa son mesajlara bakılır
        type Found = { m: any; b: { cid: string; exact: boolean; label: string; }; } | null;
        const scan = (list: any[], prev: Found): Found => {
            let best = prev;
            for (const m of list) {
                if (best?.b.exact) break;
                if (!m?.author?.bot) continue;
                const b = ttCloseButton(m);
                if (b && (!best || b.exact)) best = { m, b };
            }
            return best;
        };
        let found = scan(await ttFetchMessages(channelId, 10, { after: channelId }), null);
        const recent = await ttFetchMessages(channelId, 50);
        if (!found?.b.exact) found = scan(recent, found);
        if (!found) { ttNote(name, "Close düğmesi bulunamadı"); return "skipped"; }
        const { m: src, b: btn } = found;
        const botName = src.author?.username ?? "bot";

        const sinceId = String(recent[0]?.id ?? channelId);
        const isNew = (m: any) => ttSnowGt(String(m?.id), sinceId) && !(m?.author && m.author.bot === false);
        const isStep = (m: any) => isNew(m) && (ttLooksClosed(m) || !!ttCloseButton(m));
        const isDone = (m: any) => isNew(m) && ttLooksClosed(m);

        // Yedek kontrol: kanal adı, etkileşim sonucu (hata/pencere) ve ara sıra REST (gateway kaçırırsa)
        const makePoll = (nonce: string, pred: (m: any) => boolean) => {
            let n = 0;
            return async () => {
                if (isClosedNow()) return { closedByName: true };
                const ix = ttIx.get(nonce);
                if (ix && ix.kind !== "success") return { ix };
                if (++n % 4 === 0) return (await ttFetchMessages(channelId, 5)).find(pred) ?? null;
                return null;
            };
        };
        // Başarısızlıkta ne olduğunu anlatan not: hangi düğme, botun tepkisi, kanaldaki son bot mesajı
        const explain = async (what: string, nonce: string, step: any) => {
            const ix: TtIx | undefined = step?.ix ?? ttIx.get(nonce);
            let why = what + " (\"" + btn.label + "\" · " + botName + ")";
            if (ix?.kind === "failure") why += ": bot etkileşimi reddetti" + (ix.text ? " — " + ttShort(ix.text) : "");
            else if (ix?.kind === "modal") why += ": bot bir pencere açtı" + (ix.text ? " (\"" + ix.text + "\")" : "") + ", Close düğmesi yazısını ayarlardan düzelt";
            else if (ix?.kind === "success") why += ": bot aldı ama beklenen mesaj gelmedi";
            else why += ": bottan hiç tepki yok";
            try {
                const last = (await ttFetchMessages(channelId, 3)).find(isNew);
                if (last) why += " · son bot mesajı: \"" + ttShort(messageFullText(last) || last.content || "") + "\"";
            } catch { /* yut */ }
            console.warn("[TicketReplied] kapatma başarısız", { channel: name, why, button: btn, source: src, ix });
            return why;
        };

        const nonce1 = await ttClick(channelId, guildId, src.id, src.author.id, src.flags ?? 0, btn.cid);
        // Bot ya doğrudan kapatır ya da "emin misin?" diye sorar (çoğu zaman sana özel/ephemeral mesaj)
        const step = await ttWait(channelId, isStep, 15000, makePoll(nonce1, isStep), 1000);
        if (ttBatch.running && ttBatch.cancel) { ttNote(name, "durduruldu"); return "skipped"; }
        if (step?.closedByName || isClosedNow() || (step && !step.ix && ttLooksClosed(step))) return "ok";
        if (!step || step.ix) { ttNote(name, await explain("Close yanıtsız", nonce1, step)); return "failed"; }

        const confirm = ttCloseButton(step)!;
        const nonce2 = await ttClick(channelId, guildId, step.id, step.author?.id ?? src.author.id, step.flags ?? 0, confirm.cid);
        const done = await ttWait(channelId, isDone, 15000, makePoll(nonce2, isDone), 1000);
        if (done?.closedByName || isClosedNow() || (done && !done.ix)) return "ok";
        ttNote(name, await explain("Onay yanıtsız", nonce2, done));
        return "failed";
    } catch (e) {
        ttNote(name, ttErrText(e));
        return "failed";
    }
}

/** Kapatılmaya aday: kapanış mesajı atılmış (gri/closed) her ticket — ister bot otomatik kapatmış
 *  (closedByBot/closedBotTag), ister yetkili eliyle "sonlandırıyorum" yazmış olsun. Korumalı
 *  ticketler (sabit, ad notu, "kapatmayın" vb.) closeCandidates içinde zaten elenir. */
function isCloseCandidate(r: Result) {
    return r.state === "closed";
}

/** Kapanış mesajından sonra beklenecek süre. Ayar yoksa 1 saat. 0 = bekleme yok. */
function closeAfterAmount() {
    const raw = settings.store.closeAfterAmount;
    if (raw == null || raw === "") return 1;
    const n = Math.floor(Number(raw));
    return Number.isFinite(n) ? Math.max(0, n) : 1;
}

function closeAfterUnit() {
    return settings.store.closeAfterUnit === "minutes" ? "minutes" : "hours";
}

function closeWaitMs() {
    const n = closeAfterAmount();
    if (n <= 0) return 0;
    return n * (closeAfterUnit() === "hours" ? 3600_000 : 60_000);
}

function closeWaitLabel() {
    const n = closeAfterAmount();
    if (n <= 0) return "";
    return n + (closeAfterUnit() === "hours" ? " saat" : " dakika");
}

/** 1.1.20'deki eski varsayılanı (0 / dakika) bir kez 1 saate çeker. */
function migrateCloseAfterDefault() {
    if (settings.store.closeAfterDefaultHour) return;
    const n = Math.floor(Number(settings.store.closeAfterAmount));
    if (!Number.isFinite(n) || n <= 0) {
        settings.store.closeAfterAmount = 1;
        settings.store.closeAfterUnit = "hours";
    }
    settings.store.closeAfterDefaultHour = true;
}

/** Gri ticket, bekleme süresi dolduysa toplu kapatmaya girer. Süre yetkilinin kapanış mesajının saatinden sayılır.
 *  Bot "Ticket Yanıt Bekleniyor / sonlandırılacaktır" attıysa müşteri zaten uzun süre beklenmiştir: hemen hazır. */
function isCloseReady(r: Result, now = Date.now()) {
    if (!isCloseCandidate(r)) return false;
    if (r.closedByBot || r.closedBotTag) return true;
    const wait = closeWaitMs();
    if (!wait) return true;
    const ts = r.last?.ts || 0;
    return ts > 0 && now - ts >= wait;
}

// Gömülü akıllı kalıp: "kapat/kapa/kapan" gövdesi + olumsuz EMİR/İSTEK çekimi (yın/yınız/yalım/sın/sınlar).
//   Yakalar: kapatmayın, kapatmayınız, kapatmayalım, kapatmasın, kapamayın, kapamasın, kapanmasın, kapatılmasın...
//   Yakalamaz (bilerek): kapatmama, kapatmamanız, kapatmak, kapatmayı, kapatma(bare), kapatıldı, kapatacağım,
//   kapatıyorum, kapatmalı — bunlar "bu ticket'ı kapatmayın" emri DEĞİL, kapatma/konu hakkında laf.
//   (ör. "TPM'yi kapatmama gerek yok" ya da "kapatmamanız durumunda" artık kalkan DÜŞÜRMEZ.)
const CLOSE_PROTECT_RE = /kapa(t|n)?(ı|i)?l?ma(y[ıi]n|yal[ıi]m|s[ıi]n)/;

/** Kanal ADINA "…-kapatılmasın / -kapatmayin" gibi bir koruma notu yazılmış mı? (ad elle değiştirilince) */
function nameIsNoClose(name: string | undefined): boolean {
    const t = simplify((name || "").replace(/[-_]+/g, " ")); // tireleri boşluk yap: "ticket-27436-kapatilmasin" → "... kapatilmasin"
    if (CLOSE_PROTECT_RE.test(t)) return true;
    const ph = noClosePhrases();
    return ph.length ? ph.some(p => t.includes(p)) : false;
}

/** Ticket adı varsayılandan (ör. "ticket-30941") farklı mı — yani elle YENİDEN ADLANDIRILMIŞ mı?
 *  Varsayılan ad = ön ek + SADECE rakam. Rakamlardan sonra ek metin varsa önemli sayılıp korunur. */
function isRenamedTicket(channel: Channel): boolean {
    if (settings.store.protectRenamed === false) return false;
    const prefix = (settings.store.prefix || "ticket-").toLowerCase();
    const name = (channel.name || "").toLowerCase();
    if (!name.startsWith(prefix)) return false;
    return !/^\d+$/.test(name.slice(prefix.length)); // ön ekten sonrası sadece rakam değilse → ad değiştirilmiş
}

/** Ticketin (bot olmayan) mesajlarında "kapatmayın/kapamayın/kapatılmasın" gibi bir koruma notu var mı? */
function hasNoCloseNote(channelId: string): boolean {
    const phrases = noClosePhrases();
    const msgs = getMessages(channelId);
    if (!msgs) return false;
    for (const m of msgs) {
        if (m.bot) continue; // koruma notu yetkili/müşteri yazısıdır, bot metni değil
        if (CLOSE_PROTECT_RE.test(m.text)) return true;
        if (phrases.length && phrases.some(p => m.text.includes(p))) return true;
    }
    return false;
}

/** Ticket toplu/otomatik kapatmaya girmesin mi? (sabit, yerel sabit, ad notu ya da mesaj notu) */
function isCloseProtected(ch: Channel): boolean {
    return isPinnedTicket(ch) || isLocalPinned(ch.id) || isRenamedTicket(ch) || nameIsNoClose(ch.name) || hasNoCloseNote(ch.id);
}

function closeCandidates(guildId: string): Channel[] {
    const out: Channel[] = [];
    const now = Date.now();
    try {
        const data: any = GuildChannelStore.getChannels(guildId);
        for (const entry of data?.SELECTABLE ?? []) {
            const ch = entry?.channel as Channel | undefined;
            if (!isTicketChannel(ch) || isCloseProtected(ch!)) continue;
            if (isCloseReady(computeState(ch), now)) out.push(ch);
        }
    } catch { /* yut */ }
    return out.sort((a, b) => snowflakeTime(a.id) - snowflakeTime(b.id)); // en eski önce
}

/** Gri ama bekleme süresi henüz dolmamış (korumasız) ticket sayısı. */
function closeWaitingCount(guildId: string): number {
    if (!closeWaitMs()) return 0;
    let n = 0;
    const now = Date.now();
    try {
        const data: any = GuildChannelStore.getChannels(guildId);
        for (const entry of data?.SELECTABLE ?? []) {
            const ch = entry?.channel as Channel | undefined;
            if (!isTicketChannel(ch) || isCloseProtected(ch!)) continue;
            const r = computeState(ch);
            if (isCloseCandidate(r) && !isCloseReady(r, now)) n++;
        }
    } catch { /* yut */ }
    return n;
}

function closeTicket(channel: Channel) {
    Alerts.show({
        title: "🔒 Ticketi kapat",
        body: "#" + channel.name + " Ticket Tool'un Close düğmesiyle kapatılsın mı?\n(Onay sorusu gelirse otomatik onaylanır.)",
        confirmText: "Kapat",
        cancelText: "Vazgeç",
        onConfirm: async () => {
            const r = await ttCloseOne(channel.id, channel.guild_id!);
            if (r !== "ok") Alerts.show({ title: "⚠️ Ticket kapatılamadı", body: "#" + channel.name + ": " + (ttLastWhy || "bilinmeyen hata") });
        }
    });
}

async function ttBatchGo(guildId: string, kind: TtBatch["kind"], chans: Channel[]) {
    Object.assign(ttBatch, { running: true, kind, cancel: false, total: chans.length, done: 0, ok: 0, skipped: 0, failed: 0, current: "", notes: [] });
    bump();
    // Her kanalda bot yanıtı zaten beklendiği için kanallar arası kısa bir nefes yeterli
    const GAP = 1500;
    for (const c of chans) {
        if (ttBatch.cancel) break;
        ttBatch.current = c.name; bump();
        let r: TtResult;
        if (kind === "close") {
            const live = ChannelStore.getChannel(c.id);
            if (live && isCloseProtected(live)) { ttNote(c.name, "korumalı (sabit ya da \"kapatmayın\" notu) — atlandı"); r = "skipped"; }
            else if (live && !isCloseReady(computeState(live))) {
                const st = computeState(live);
                ttNote(c.name, isCloseCandidate(st)
                    ? "kapanışın üzerinden henüz " + closeWaitLabel() + " geçmedi"
                    : "durum değişti (müşteri yazmış olabilir)");
                r = "skipped";
            }
            else r = await ttCloseOne(c.id, guildId);
        } else {
            r = await ttCleanupOne(c.id, guildId);
        }
        if (r === "ok") ttBatch.ok++; else if (r === "failed") ttBatch.failed++; else ttBatch.skipped++;
        ttBatch.done++; bump();
        if (!ttBatch.cancel && ttBatch.done < ttBatch.total) await ttSleep(GAP);
    }
    const canceled = ttBatch.cancel;
    ttBatch.running = false; ttBatch.current = ""; bump();
    const close = kind === "close";
    const title = close ? "🔒 Toplu kapatma" : "🧹 Closed temizliği";
    Alerts.show({
        title: title + (canceled ? " durduruldu" : " bitti"),
        body: (close ? "Kapatıldı: " : "Silindi: ") + ttBatch.ok +
            "\nAtlandı: " + ttBatch.skipped +
            (ttBatch.failed ? "\nHata: " + ttBatch.failed : "") +
            "\nİşlenen: " + ttBatch.done + " / " + ttBatch.total +
            (ttBatch.notes.length ? "\n\nAyrıntı:\n" + ttBatch.notes.join("\n") : "") +
            (close ? "" : "\n\nAtlananlar silinmedi — elle kontrol edilebilir.")
    });
}

function ttRunBatch(guildId: string) {
    if (ttBatch.running) return;
    const pref = ttClosedPrefix();
    const chans = closedChannels(guildId);
    if (!chans.length) { Alerts.show({ title: "Temiz 👍", body: "Kapatılacak \"" + pref + "\" kanalı bulunamadı." }); return; }
    Alerts.show({
        title: "🧹 Closed temizliği",
        body: chans.length + " adet \"" + pref + "\" kanalı bulundu.\n\n" +
            "Her biri SIRAYLA işlenecek: transcript alınıp ancak \"saved\" onayı görülünce silinecek. " +
            "Onay gelmeyen veya paneli olmayan kanallar SİLİNMEZ, atlanır.\n\n" +
            "Başlatılsın mı?",
        confirmText: "Başlat",
        cancelText: "Vazgeç",
        onConfirm: () => { ttBatchGo(guildId, "cleanup", chans); }
    });
}

function ttRunCloseBatch(guildId: string) {
    if (ttBatch.running) return;
    const chans = closeCandidates(guildId);
    const waitLabel = closeWaitLabel();
    if (!chans.length) {
        const waiting = closeWaitingCount(guildId);
        Alerts.show({
            title: "Kapatılacak ticket yok 👍",
            body: waiting && waitLabel
                ? waiting + " gri ticket var ama kapanış mesajının üzerinden henüz " + waitLabel + " geçmedi."
                : "Kapanış mesajı atılmış (gri) ticket yok."
        });
        return;
    }
    const list = chans.slice(0, 20).map(c => "#" + c.name).join(", ") + (chans.length > 20 ? " …" : "");
    Alerts.show({
        title: "🔒 Ticketleri kapat",
        body: chans.length + " ticket kapatılacak (kapanış mesajı atılmış" + (waitLabel ? ", üzerinden " + waitLabel + " geçmiş" : "") + " gri ticketler):\n" + list + "\n\n" +
            "Her biri sırayla Close düğmesiyle kapatılır; o arada müşteri yazmışsa veya süre dolmamışsa atlanır. " +
            "Kanallar \"" + ttClosedPrefix() + "-\" olur; silmek için sonra \"Closed'leri temizle\"yi kullan.\n\n" +
            "Başlatılsın mı?",
        confirmText: "Kapat",
        cancelText: "Vazgeç",
        onConfirm: () => { ttBatchGo(guildId, "close", chans); }
    });
}

// ---------------------------------------------------------------- açılış animasyonu

// Görünümü splash.ts üretir; burada yalnız ne zaman gösterileceği var
let splashDone = false; // Discord açılışı başına bir kez
let splashWait: ReturnType<typeof setTimeout> | null = null;

/** Hesap ve sunucu yüklenince, pencere görünürken bir kez gösterir (sunucuda olmayan hesapta hiç göstermez). */
function waitForSplash() {
    if (splashDone) return;
    splashWait = setTimeout(() => {
        splashWait = null;
        if (settings.store.welcomeSplash === false) return;
        if (!UserStore.getCurrentUser()?.username || document.hidden || !GuildStore.getGuild(ONLY_GUILD_ID)) return waitForSplash();
        splashDone = true;
        playWelcomeSplash();
    }, 1000);
}

const BASE_DESCRIPTION = "Ticket kanallarını renklendirir: cevapsız (kırmızı), senin cevabın (yeşil), başka staff (mavi), müşteri bekliyor (turuncu), butona basıldı (kullanıcı pembe K / yetkili mor Y), kapanış mesajı atıldı (gri).";
let recentUpdate = false;

// Vencord'un eklenti listesindeki kırmızı "NEW" rozeti: Vencord, eklentinin ilk görüldüğü zamanı
// "Vencord_existingPlugins" kaydında tutar ve o andan 2 gün NEW gösterir. Güncelleme zamanını oraya yazarız.
// Her açılışta tekrarlanır: tek bir yazma kaçsa da (yarış, erken kapanma) rozet yine görünür.
async function markNewBadge(atMs: number) {
    try {
        const seen: Record<string, number> = (await DataStore.get("Vencord_existingPlugins")) ?? {};
        const at = atMs / 1000;
        if ((seen.TicketReplied ?? 0) >= at) return;
        seen.TicketReplied = at;
        await DataStore.set("Vencord_existingPlugins", seen);
    } catch { /* yut */ }
}

async function refreshUpdateMarks() {
    try {
        const at = Number(await DataStore.get(UPDATED_AT_KEY)) || 0;
        recentUpdate = at > 0 && Date.now() - at < 3 * 24 * 3600_000;
        if (recentUpdate) await markNewBadge(at);
    } catch { /* yut */ }
}

export default definePlugin({
    name: "TicketReplied",
    // Güncellemeden sonraki 3 gün eklenti kartının açıklamasında sürüm yazar (Vencord kartı description'ı her çizimde okur)
    get description() {
        return (recentUpdate ? `🆕 ${PLUGIN_VERSION} sürümüne güncellendi · ` : "") + BASE_DESCRIPTION;
    },
    authors: [{ name: "royroyfx", id: 850759885783826493n }],
    settings,
    managedStyle,

    patches: [
        {
            find: "UNREAD_IMPORTANT:",
            replacement: {
                match: /\.Children\.count.+?:null(?<=,channel:(\i).+?)/,
                replace: "$&,$self.TicketMarker($1)"
            }
        }
    ],

    flux: {
        MESSAGE_CREATE({ message, optimistic }: { message: any; optimistic?: boolean; }) {
            if (optimistic) return;
            ttFeed(message);
            try { autoCloseOnMessage(message); } catch { /* otomasyon hatası renklendirmeyi bozmasın */ }
            const cached = restCache.get(message?.channel_id);
            if (cached) {
                const n = normalize(message);
                if (n && !cached.some(m => m.id === n.id)) {
                    cached.push(n);
                    if (cached.length > FETCH_LIMIT * 2) cached.splice(0, cached.length - FETCH_LIMIT);
                    bump();
                    scheduleCacheSave();
                }
            } else if (isTicketChannel(ChannelStore.getChannel(message?.channel_id))) {
                // Yeni ticket (önbellekte yok): mesajı yoksa çek, varsa paneli tazele ki hemen düşsün
                if (!storeMessages(message.channel_id)) enqueue(message.channel_id, true);
                else bump();
            }
        },
        MESSAGE_UPDATE({ message }: { message: any; }) {
            // "Transcript saved" onayı panel mesajının düzenlenmesiyle de gelebilir
            ttFeed(message);
            try { autoCloseOnEdit(message); } catch { /* yut */ }
        },
        MESSAGE_DELETE({ id, channelId }: { id: string; channelId: string; }) {
            const cached = restCache.get(channelId);
            if (!cached) return;
            const i = cached.findIndex(m => m.id === id);
            if (i !== -1) { cached.splice(i, 1); bump(); }
        },
        MESSAGE_DELETE_BULK({ ids, channelId }: { ids: string[]; channelId: string; }) {
            const cached = restCache.get(channelId);
            if (!cached) return;
            const set = new Set(ids);
            restCache.set(channelId, cached.filter(m => !set.has(m.id)));
            bump();
        },
        // Düğme basmalarının sonucu (toplu kapatmada bot reddetti mi / pencere mi açtı)
        INTERACTION_SUCCESS(e: any) { ttIxSet(e, "success"); },
        INTERACTION_FAILURE(e: any) { ttIxSet(e, "failure", e?.errorMessage ?? e?.error_message ?? e?.reason); },
        INTERACTION_MODAL_CREATE(e: any) { ttIxSet(e, "modal", e?.title); },
        CHANNEL_SELECT({ channelId }: { channelId?: string; }) {
            scheduleCounters();
            void channelId;
        },
        CHANNEL_CREATE({ channel }: { channel: Channel; }) {
            // Yeni ticket açıldı: hemen mesajını çek ve paneli tazele (sağ panele beklemeden düşsün)
            if (!isTicketChannel(channel)) return;
            if (!storeMessages(channel.id)) enqueue(channel.id, true);
            bump();
        },
        CHANNEL_DELETE({ channel }: { channel: Channel; }) {
            restCache.delete(channel?.id);
            fresh.delete(channel?.id);
            scheduleCacheSave();
        },
        // Bağlantı koptuysa arada kaçan mesajlar olabilir: önbelleği tazele
        CONNECTION_OPEN() {
            // Önbelleği silmeden "eski" say: renkler kaybolmaz, arka planda tazelenir
            fresh.clear();
            setTimeout(scanGuildTickets, 1500);
            bump();
        },
    },

    start() {
        // Eski sürüm "cevapladım" işaretlerini kalıcı saklıyordu; yanlış işaretlerin kaynağı buydu.
        if (Object.keys(settings.store.repliedChannels ?? {}).length) settings.store.repliedChannels = {};
        migrateCloseAfterDefault();
        migrateUpdateCheckDefault();
        applyTicketTheme();
        installSort();
        loadLocalHO();
        loadCache().then(() => setTimeout(scanGuildTickets, 1000));
        // Süre yazıları ve sayaç için dakikalık yenileme; sayaç DOM'u Discord yeniden çizerse diye 3 sn'de bir kontrol
        tickTimer = setInterval(() => bump(), 30000);
        counterInterval = setInterval(updateCounters, 3000);
        waitForSplash();
        void refreshUpdateMarks();
        setTimeout(() => { void showWhatsNew(); }, 3000);
        setTimeout(() => { void notifyTicketUpdate(); }, 8000);
        scheduleUpdateChecks();
    },

    stop() {
        if (splashWait) clearTimeout(splashWait);
        splashWait = null;
        removeSplash();
        if (tickTimer) clearInterval(tickTimer);
        if (updateTimer) clearInterval(updateTimer);
        updateTimer = null;
        if (counterInterval) clearInterval(counterInterval);
        tickTimer = counterInterval = null;
        for (const p of ttPending.values()) if (p.timer) clearTimeout(p.timer);
        ttPending.clear();
        ttBatch.cancel = true;
        for (const w of [...ttWaiters]) w.done(null);
        ttLock.clear();
        ttMyClose.clear();
        ttPanel.clear();
        uninstallSort();
        document.querySelectorAll(".vc-ticket-counter, .vc-ticket-desk-toggle, .vc-ticket-sort").forEach(e => e.remove());
        document.querySelectorAll("[data-vc-desk-cat]").forEach(e => e.removeAttribute("data-vc-desk-cat"));
        delete document.documentElement.dataset.vcTicketDesk;
        delete document.documentElement.dataset.vcTicketDeskHidePinned;
        delete document.documentElement.dataset.vcTicketDeskCompact;
        unmountPanel();
        removeVoiceBox();
        lastDeskState = "";
        restCache.clear();
        fresh.clear();
        queue.length = 0;
        queued.clear();
        const root = document.documentElement;
        delete root.dataset.vcTicketStyle;
        for (const v of ["replied", "attention", "attention-other", "none", "staff", "button", "button-staff", "closed"]) root.style.removeProperty(`--vc-ticket-${v}-color`);
    },

    contextMenus: {
        "channel-context"(children, { channel }: { channel: Channel; }) {
            if (!isTicketChannel(channel)) return;
            children.push(
                <Menu.MenuSeparator />,
                ...TicketActionItems(channel),
                <Menu.MenuItem
                    id="vc-ticket-replied-refresh"
                    label="Ticket durumunu yenile"
                    action={() => {
                        restCache.delete(channel.id);
                        fresh.delete(channel.id);
                        bump();
                        enqueue(channel.id, true);
                    }}
                />
            );
        }
    },

    TicketMarker: (channel: Channel) => (
        <ErrorBoundary noop>
            <TicketMarker channel={channel} />
        </ErrorBoundary>
    ),
});
