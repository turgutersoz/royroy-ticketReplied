/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Açılış ekranı: günün saatine göre selam + mesaj, seçilebilir kullanıcı adı ve avatar efekti.
// Yalnız DOM üretir (Discord/React bağımlılığı yok); ayarlardaki resimli seçim de aynı parçaları kullanır.

export type Period = "sabah" | "ogle" | "gunduz" | "aksam" | "gece";
export type Effect = "yukselis" | "neon" | "daktilo" | "dalga" | "altin" | "glitch" | "odak" | "konfeti";
export type EffectChoice = Effect | "auto" | "random";
export type Avatar = "halka" | "neon" | "gokkusagi" | "yorunge" | "isik" | "radar" | "alev" | "altin" | "sade";
export type AvatarChoice = Avatar | "auto" | "random";
export type SplashTexts = Partial<Record<Period, { hello?: string; message?: string; }>>;

interface PeriodInfo { id: Period; label: string; from: number; to: number; hello: string; messages: string[]; effect: Effect; avatar: Avatar; }

/** from dahil, to hariç; gece yarısını aşan aralık (22-5) desteklenir. */
export const PERIODS: PeriodInfo[] = [
    {
        id: "sabah", label: "Sabah", from: 5, to: 11, hello: "Günaydın", effect: "yukselis", avatar: "isik",
        messages: ["Güne güzel bir başlangıç olsun.", "Kahven hazırsa başlayalım.", "Yeni gün, temiz masa."],
    },
    {
        id: "ogle", label: "Öğle", from: 11, to: 14, hello: "İyi öğlenler", effect: "dalga", avatar: "halka",
        messages: ["Yemek molasını unutma.", "Günün yarısı tamam, böyle devam.", "Öğle yoğunluğuna hazır mısın?"],
    },
    {
        id: "gunduz", label: "Öğleden sonra", from: 14, to: 17, hello: "İyi günler", effect: "konfeti", avatar: "gokkusagi",
        messages: ["Bekleyen ticketlere bir göz atalım.", "Enerjin yerindeyse başlayalım.", "Güzel gidiyorsun, devam."],
    },
    {
        id: "aksam", label: "Akşam", from: 17, to: 22, hello: "İyi akşamlar", effect: "neon", avatar: "alev",
        messages: ["Akşam vardiyası başlasın.", "Günün en yoğun saatleri, kolay gelsin.", "Çayını al, masaya geç."],
    },
    {
        id: "gece", label: "Gece", from: 22, to: 5, hello: "İyi geceler", effect: "altin", avatar: "yorunge",
        messages: ["Gece vardiyası sana emanet.", "Herkes uyurken sen buradasın.", "Sessiz saatler, kolay gelsin."],
    },
];

export const EFFECTS: { id: EffectChoice; label: string; }[] = [
    { id: "auto", label: "Saate göre" },
    { id: "random", label: "Rastgele" },
    { id: "yukselis", label: "Yükseliş" },
    { id: "neon", label: "Neon" },
    { id: "daktilo", label: "Daktilo" },
    { id: "dalga", label: "Dalga" },
    { id: "altin", label: "Altın parıltı" },
    { id: "glitch", label: "Glitch" },
    { id: "odak", label: "Odaklanma" },
    { id: "konfeti", label: "Konfeti" },
];

export const AVATARS: { id: AvatarChoice; label: string; }[] = [
    { id: "auto", label: "Saate göre" },
    { id: "random", label: "Rastgele" },
    { id: "halka", label: "Ticket halkası" },
    { id: "neon", label: "Neon" },
    { id: "gokkusagi", label: "Gökkuşağı" },
    { id: "yorunge", label: "Yörünge" },
    { id: "isik", label: "Işınlar" },
    { id: "radar", label: "Radar" },
    { id: "alev", label: "Alev" },
    { id: "altin", label: "Altın" },
    { id: "sade", label: "Efektsiz" },
];

const REAL_EFFECTS = EFFECTS.map(e => e.id).filter((e): e is Effect => e !== "auto" && e !== "random");
const REAL_AVATARS = AVATARS.map(a => a.id).filter((a): a is Avatar => a !== "auto" && a !== "random");
const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)];

export function periodAt(hour = new Date().getHours()): PeriodInfo {
    return PERIODS.find(p => p.from < p.to ? hour >= p.from && hour < p.to : hour >= p.from || hour < p.to)!;
}

export const DEFAULT_EFFECT: Effect = "altin";

// Ayar dosyasında tanınmayan bir değer varsa ad efekti varsayılana, avatar saate göreye döner
export function resolveEffect(choice: unknown, period = periodAt()): Effect {
    if (choice === "random") return pick(REAL_EFFECTS);
    if (choice === "auto") return period.effect;
    return REAL_EFFECTS.find(e => e === choice) ?? DEFAULT_EFFECT;
}
export function resolveAvatar(choice: unknown, period = periodAt()): Avatar {
    if (choice === "random") return pick(REAL_AVATARS.filter(a => a !== "sade"));
    return REAL_AVATARS.find(a => a === choice) ?? period.avatar;
}
function div(cls: string, text?: string) {
    const el = document.createElement("div");
    el.className = `vc-ticket-splash${cls}`;
    if (text != null) el.textContent = text;
    return el;
}

const NS = "http://www.w3.org/2000/svg";

/** Profil fotoğrafının çevresindeki halka: 4 ticket rengi sırayla çizilir, sonra hepsi "cevaplandı" yeşiline döner. */
function ring() {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("class", "vc-ticket-splash-ring");
    for (const k of ["none", "awaiting", "staff", "mine", "done"]) {
        const c = document.createElementNS(NS, "circle");
        c.setAttribute("cx", "50");
        c.setAttribute("cy", "50");
        c.setAttribute("r", "47");
        c.setAttribute("pathLength", "100");
        c.setAttribute("data-k", k);
        svg.appendChild(c);
    }
    return svg;
}

/** Efektin parçaları: yörüngede gezegen, radarda dalga, altında parıltı */
const AURA_PARTS: Partial<Record<Avatar, number>> = { yorunge: 3, radar: 3, altin: 6 };

/** Profil fotoğrafı ve çevresindeki efekt. Fotoğraf yüklenemezse altındaki baş harf görünür. */
export function buildAvatar(name: string, avatarUrl: string | null | undefined, effect: Avatar) {
    const avatar = div("-avatar", (Array.from(name)[0] ?? "?").toLocaleUpperCase("tr"));
    if (avatarUrl) {
        const img = document.createElement("img");
        img.alt = "";
        img.onerror = () => img.remove();
        img.src = avatarUrl;
        avatar.appendChild(img);
    }
    const badge = div("-badge");
    badge.dataset.avatar = effect;
    if (effect === "halka") {
        badge.append(div("-pulse"), avatar, ring());
        return badge;
    }
    const aura = div("-aura");
    for (let i = 0; i < (AURA_PARTS[effect] ?? 0); i++) {
        const part = document.createElement("i");
        part.style.setProperty("--i", String(i));
        aura.appendChild(part);
    }
    badge.append(aura, avatar);
    return badge;
}

/** Seçim resmi: sayfaya eklenmiş öğenin animasyonlarını verilen anda dondurur. */
export function freezeAt(el: Element, ms: number) {
    for (const a of el.getAnimations({ subtree: true })) {
        a.pause();
        a.currentTime = ms;
    }
}

// Seçim resminde efektin en belirgin göründüğü an (ms)
const STILL_AT: Record<Effect, number> = { yukselis: 330, neon: 1500, daktilo: 430, dalga: 1250, altin: 1000, glitch: 1130, odak: 520, konfeti: 480 };
const CONFETTI = [
    ["none", "#ed4245"], ["attention", "#faa61a"], ["attention-other", "#e8d44d"], ["button", "#eb459e"],
    ["button-staff", "#9b59b6"], ["staff", "#5865f2"], ["replied", "#57f287"],
];

/** Kullanıcı adı. start: ilk harfin gecikmesi (ms); still: seçim resmi için efektin ortasında donmuş kare. */
export function buildName(name: string, effect: Effect, { start = 0, still = false } = {}) {
    const chars = Array.from(name);
    const title = div("-name");
    title.dataset.effect = effect;
    title.dataset.text = name; // glitch kopyaları
    if (still) title.dataset.still = "1";
    title.style.setProperty("--len", String(Math.max(8, chars.length)));
    const shift = still ? STILL_AT[effect] : 0;
    const step = Math.min(effect === "daktilo" ? 90 : 45, (effect === "daktilo" ? 1000 : 500) / chars.length);
    title.style.setProperty("--step", `${Math.round(step)}ms`);
    title.style.setProperty("--start", `${start - shift}ms`);
    title.style.setProperty("--end", `${Math.round(start + step * chars.length - shift)}ms`);
    chars.forEach((c, i) => {
        const span = document.createElement("span");
        span.textContent = c;
        span.style.setProperty("--d", `${Math.round(start + i * step - shift)}ms`);
        span.style.setProperty("--w", `${Math.round(start + i * 80 - shift)}ms`); // sürekli dalga/parıltı sırası
        title.appendChild(span);
    });
    if (effect === "konfeti") {
        for (let i = 0; i < 36; i++) {
            const a = (i / 36) * Math.PI * 2, dist = 1.6 + (i * 7 % 10) / 5;
            const p = document.createElement("i");
            p.style.setProperty("--x", `${(Math.cos(a) * dist * 1.9).toFixed(2)}em`);
            p.style.setProperty("--y", `${(Math.sin(a) * dist * 0.75 - 0.5).toFixed(2)}em`);
            p.style.setProperty("--r", `${(i * 97) % 720 - 360}deg`);
            const [key, fallback] = CONFETTI[i % CONFETTI.length];
            p.style.background = `var(--vc-ticket-${key}-color, ${fallback})`;
            title.appendChild(p);
        }
    }
    return title;
}

const SPLASH_MS = 5400;
let splashEl: HTMLElement | null = null;
let splashTimer: ReturnType<typeof setTimeout> | null = null;

export interface SplashOptions {
    name: string;
    avatarUrl?: string | null;
    effect?: unknown;
    avatar?: unknown;
    texts?: SplashTexts | null;
    period?: PeriodInfo;
}

export function showSplash({ name, avatarUrl, effect, avatar, texts, period = periodAt() }: SplashOptions) {
    removeSplash();
    const custom = texts?.[period.id];

    const root = div("");
    root.setAttribute("aria-hidden", "true");
    root.style.setProperty("--splash-ms", `${SPLASH_MS}ms`);

    const box = div("-box");
    box.append(
        buildAvatar(name, avatarUrl, resolveAvatar(avatar, period)),
        div("-hello", custom?.hello?.trim() || period.hello),
        buildName(name, resolveEffect(effect, period), { start: 850 }),
        div("-message", custom?.message?.trim() || pick(period.messages)),
    );
    root.appendChild(box);
    document.body.appendChild(root);
    splashEl = root;
    splashTimer = setTimeout(removeSplash, SPLASH_MS);
}

export function removeSplash() {
    if (splashTimer) clearTimeout(splashTimer);
    splashTimer = null;
    splashEl?.remove();
    splashEl = null;
}
