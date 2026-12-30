/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { copyWithToast } from "@utils/discord";
import { OptionType, PluginNative } from "@utils/types";
import {
    Alerts,
    Checkbox,
    ColorPicker,
    GuildRoleStore,
    GuildStore,
    TextInput,
    useEffect,
    useRef,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";

import { AvatarChoice, AVATARS, buildAvatar, buildName, DEFAULT_EFFECT, Effect, EffectChoice, EFFECTS, freezeAt, PERIODS, periodAt, resolveAvatar, resolveEffect, showSplash, SplashTexts } from "./splash";
import { PLUGIN_REPO, PLUGIN_VERSION } from "./version";
import versionInfo from "./version.json";

// ---- sürüm notları ve "YENİ" işareti
export const PLUGIN_NOTES = String((versionInfo as any)?.notes ?? "").trim();
export const LAST_VERSION_KEY = "royroy-TicketReplied_lastVersion_v1";
export const UPDATED_AT_KEY = "royroy-TicketReplied_updatedAt_v1";
const NEW_BADGE_MS = 3 * 24 * 3600_000; // güncellemeden sonra 3 gün "YENİ" görünür

/** Güncelleme sonrası 3 gün içindeyse true (ayarlardaki YENİ rozeti için) */
export async function isRecentlyUpdated() {
    const at = Number(await DataStore.get(UPDATED_AT_KEY)) || 0;
    return at > 0 && Date.now() - at < NEW_BADGE_MS;
}

/** Eklenti YALNIZ bu sunucuda çalışır; diğer sunucularda hiçbir şey yapmaz. */
export const ONLY_GUILD_ID = "797770441754017802";

type RepliedMap = Record<string, true>;
type RoleMap = Record<string, true>;
export type TicketStyle = "subtle" | "bold" | "glow" | "neon";

const PRESETS = [
    "#57f287", "#3ba55d", "#00ff9c", "#faa61a", "#ed4245",
    "#eb459e", "#5865f2", "#00b0f4", "#f47b67", "#9b59b6",
    "#1abc9c", "#e67e22", "#f1c40f", "#2ecc71", "#3498db",
];

function hexToInt(hex: string, fallback = "#57f287") {
    const cleaned = (hex || fallback).replace("#", "").slice(0, 6);
    return parseInt(cleaned.padStart(6, "0"), 16);
}

function intToHex(color: number) {
    return `#${(color >>> 0).toString(16).padStart(6, "0").slice(-6)}`;
}

function norm(s: string) {
    return (s || "").toLocaleLowerCase("tr");
}

export function applyTicketTheme() {
    const color = settings.store.highlightColor || "#57f287";
    const attention = settings.store.attentionColor || "#faa61a";
    const attentionOther = settings.store.attentionOtherColor || "#e8d44d";
    const none = settings.store.noneColor || "#ed4245";
    const staff = settings.store.staffColor || "#5865f2";
    const button = settings.store.buttonColor || "#eb459e";
    const buttonStaff = settings.store.buttonStaffColor || "#9b59b6";
    const closed = settings.store.closedColor || "#80848e";
    const style = (settings.store.effectStyle || "glow") as TicketStyle;
    document.documentElement.style.setProperty("--vc-ticket-replied-color", color);
    document.documentElement.style.setProperty("--vc-ticket-attention-color", attention);
    document.documentElement.style.setProperty("--vc-ticket-attention-other-color", attentionOther);
    document.documentElement.style.setProperty("--vc-ticket-none-color", none);
    document.documentElement.style.setProperty("--vc-ticket-staff-color", staff);
    document.documentElement.style.setProperty("--vc-ticket-button-color", button);
    document.documentElement.style.setProperty("--vc-ticket-button-staff-color", buttonStaff);
    document.documentElement.style.setProperty("--vc-ticket-closed-color", closed);
    document.documentElement.dataset.vcTicketStyle = style;
}

function persist() {
    // CUSTOM alanları Settings proxy üzerinden diske yazılır
    settings.store.staffRoles = { ...(settings.store.staffRoles || {}) };
}

function ColorBlock({
    title,
    description,
    value,
    fallback,
    onChange,
}: {
    title: string;
    description: string;
    value: string;
    fallback: string;
    onChange: (hex: string) => void;
}) {
    return (
        <div className="vc-ticket-replied-color-setting">
            <Heading className={Margins.bottom8}>{title}</Heading>
            <Paragraph className={Margins.bottom8}>{description}</Paragraph>
            <ColorPicker
                color={hexToInt(value, fallback)}
                onChange={v => { if (v != null) onChange(intToHex(v)); }}
                showEyeDropper={false}
                suggestedColors={PRESETS}
            />
            <Paragraph className={Margins.top8} style={{ opacity: 0.7 }}>
                Seçili: {value || fallback}
            </Paragraph>
        </div>
    );
}

function HighlightColorSetting() {
    const current = settings.use(["highlightColor"]).highlightColor || "#57f287";
    return (
        <ColorBlock
            title="Sen cevapladın rengi"
            description="Ticket'a sen yazdın ve son söz staff'ta."
            value={current}
            fallback="#57f287"
            onChange={hex => {
                settings.store.highlightColor = hex;
                applyTicketTheme();
            }}
        />
    );
}

function AttentionColorSetting() {
    const current = settings.use(["attentionColor"]).attentionColor || "#faa61a";
    return (
        <ColorBlock
            title="Senin ticketinde müşteri bekliyor rengi"
            description="Ticket'ta en son sen cevap verdin, sonra müşteri yazdı (cevap senden bekleniyor)."
            value={current}
            fallback="#faa61a"
            onChange={hex => {
                settings.store.attentionColor = hex;
                applyTicketTheme();
            }}
        />
    );
}

function AttentionOtherColorSetting() {
    const current = settings.use(["attentionOtherColor"]).attentionOtherColor || "#e8d44d";
    return (
        <ColorBlock
            title="Başka staff'ın ticketinde müşteri bekliyor rengi"
            description="Ticket'ta en son başka bir staff cevap verdi, sonra müşteri yazdı."
            value={current}
            fallback="#e8d44d"
            onChange={hex => {
                settings.store.attentionOtherColor = hex;
                applyTicketTheme();
            }}
        />
    );
}

function NoneColorSetting() {
    const current = settings.use(["noneColor"]).noneColor || "#ed4245";
    return (
        <ColorBlock
            title="Hiç cevap verilmedi rengi"
            description="Ticket'a henüz hiçbir staff (sen dahil) yazmadı."
            value={current}
            fallback="#ed4245"
            onChange={hex => {
                settings.store.noneColor = hex;
                applyTicketTheme();
            }}
        />
    );
}

function StaffColorSetting() {
    const current = settings.use(["staffColor"]).staffColor || "#5865f2";
    return (
        <ColorBlock
            title="Başka staff cevapladı rengi"
            description="Başka bir staff yazdı, sen yazmadın; son söz staff'ta."
            value={current}
            fallback="#5865f2"
            onChange={hex => {
                settings.store.staffColor = hex;
                applyTicketTheme();
            }}
        />
    );
}

function ButtonColorSetting() {
    const current = settings.use(["buttonColor"]).buttonColor || "#eb459e";
    return (
        <ColorBlock
            title="Kullanıcı butona bastı rengi (K)"
            description="Son hareket: müşteri bir bot butonuna bastı (ör. Ödeme Sorunu)."
            value={current}
            fallback="#eb459e"
            onChange={hex => {
                settings.store.buttonColor = hex;
                applyTicketTheme();
            }}
        />
    );
}

function ButtonStaffColorSetting() {
    const current = settings.use(["buttonStaffColor"]).buttonStaffColor || "#9b59b6";
    return (
        <ColorBlock
            title="Yetkili butona bastı rengi (Y)"
            description="Son hareket: bir yetkili (sen dahil) bot butonuna bastı."
            value={current}
            fallback="#9b59b6"
            onChange={hex => {
                settings.store.buttonStaffColor = hex;
                applyTicketTheme();
            }}
        />
    );
}

function ClosedColorSetting() {
    const current = settings.use(["closedColor"]).closedColor || "#80848e";
    return (
        <ColorBlock
            title="Kapanış mesajı atıldı rengi"
            description="Staff kapanış mesajını attı, müşteri sonra yazmadı: ticket kapatılabilir."
            value={current}
            fallback="#80848e"
            onChange={hex => {
                settings.store.closedColor = hex;
                applyTicketTheme();
            }}
        />
    );
}

function CloseAfterSetting() {
    const s = settings.use(["closeAfterAmount", "closeAfterUnit"]);
    const parsed = Math.floor(Number(s.closeAfterAmount));
    const amount = s.closeAfterAmount == null || s.closeAfterAmount === "" || !Number.isFinite(parsed) ? 1 : Math.max(0, parsed);
    const unit = s.closeAfterUnit === "minutes" ? "minutes" : "hours";
    const [draft, setDraft] = useState(String(amount));
    useEffect(() => { setDraft(String(amount)); }, [amount]);

    const saveAmount = (raw: string) => {
        setDraft(raw);
        const n = Math.floor(Number(raw));
        settings.store.closeAfterAmount = Number.isFinite(n) && n > 0 ? n : 0;
    };

    return (
        <div className="vc-ticket-replied-closeafter">
            <Heading className={Margins.bottom8}>⏱️ Kapatma beklemesi</Heading>
            <Paragraph className={Margins.bottom8}>
                Kapanış mesajından (ör. ticketı sonlandırıyorum) sonra bu süre geçmeden Masa’daki 🔒 Kapat o tickete dokunmaz. 0 = bekleme yok. Süre kapanış mesajının saatinden işler; müşteri sonradan yazarsa sıfırlanır. Botun “Ticket Yanıt Bekleniyor” mesajı atılan ticketlar beklemeden kapatma listesine girer.
            </Paragraph>
            <div className="vc-ticket-replied-closeafter-row">
                <TextInput
                    type="number"
                    value={draft}
                    onChange={saveAmount}
                    placeholder="1"
                />
                <div className="vc-ticket-replied-closeafter-units" role="group" aria-label="Süre birimi">
                    <button type="button" data-on={unit === "minutes" ? "1" : "0"} onClick={() => { settings.store.closeAfterUnit = "minutes"; }}>Dakika</button>
                    <button type="button" data-on={unit === "hours" ? "1" : "0"} onClick={() => { settings.store.closeAfterUnit = "hours"; }}>Saat</button>
                </div>
            </div>
            <Paragraph className={Margins.top8} style={{ opacity: 0.75 }}>
                {amount > 0
                    ? `Şu an: kapanıştan sonra ${amount} ${unit === "hours" ? "saat" : "dakika"} beklenir.`
                    : "Şu an: bekleme yok, gri ticketler hemen kapanır."}
            </Paragraph>
        </div>
    );
}

function ownAvatarUrl(size: number): string | null {
    try { return UserStore.getCurrentUser()?.getAvatarURL(undefined, size) ?? null; } catch { return null; } // baş harf görünür
}

/** Açılış ekranını kayıtlı ayarlarla oynatır (Discord açılışı ve ayarlardaki önizleme) */
export function playWelcomeSplash(period = periodAt()) {
    const user = UserStore.getCurrentUser();
    if (!user?.username) return;
    const { welcomeEffect: effect, welcomeAvatar: avatar, welcomeTexts: texts } = settings.store;
    showSplash({ name: user.username, avatarUrl: ownAvatarUrl(256), effect, avatar, texts: texts as SplashTexts, period });
}

/** Efekt resmi: durağan halde efektin ortasından bir kare, üzerine gelince canlı oynar. */
function EffectArt({ choice, name, live }: { choice: EffectChoice; name: string; live: boolean; }) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const draw = () => {
            const effect: Effect = choice === "random" && !live ? "konfeti" : resolveEffect(choice);
            ref.current?.replaceChildren(buildName(name, effect, { still: !live }));
        };
        draw();
        if (!live) return;
        const id = setInterval(draw, 2600);
        return () => clearInterval(id);
    }, [choice, name, live]);
    return <div ref={ref} className="vc-ticket-splash-tile-art" />;
}

/** Avatar efekti resmi: kullanıcının kendi fotoğrafıyla; durağan halde tek kare, üzerine gelince canlı oynar. */
function AvatarArt({ choice, live }: { choice: AvatarChoice; live: boolean; }) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const name = UserStore.getCurrentUser()?.username ?? "?";
        const draw = () => {
            const badge = buildAvatar(name, ownAvatarUrl(128), choice === "random" && !live ? "gokkusagi" : resolveAvatar(choice));
            ref.current?.replaceChildren(badge);
            if (!live) freezeAt(badge, 1500);
        };
        draw();
        if (!live) return;
        const id = setInterval(draw, 3600);
        return () => clearInterval(id);
    }, [choice, live]);
    return <div ref={ref} className="vc-ticket-splash-tile-art" />;
}

function SplashTile({ label, selected, onClick, children }: { label: string; selected: boolean; onClick(): void; children(live: boolean): any; }) {
    const [live, setLive] = useState(false);
    return (
        <button
            type="button"
            className="vc-ticket-splash-tile"
            aria-pressed={selected}
            onClick={onClick}
            onMouseEnter={() => setLive(true)}
            onMouseLeave={() => setLive(false)}
            onFocus={() => setLive(true)}
            onBlur={() => setLive(false)}
        >
            {children(live)}
            <span className="vc-ticket-splash-tile-label">{selected ? "✓ " : ""}{label}</span>
        </button>
    );
}

function ChoiceBadge({ id }: { id: string; }) {
    if (id !== "auto" && id !== "random") return null;
    return <span className="vc-ticket-splash-tile-badge">{id === "auto" ? "🕒" : "🎲"}</span>;
}

function WelcomeSplashSetting() {
    const s = settings.use(["welcomeEffect", "welcomeAvatar", "welcomeTexts"]);
    const effect = s.welcomeEffect || DEFAULT_EFFECT;
    const avatar = s.welcomeAvatar || "auto";
    const texts = (s.welcomeTexts ?? {}) as SplashTexts;
    // Küçük resme sığsın diye uzun adların başı gösterilir
    const name = Array.from(UserStore.getCurrentUser()?.username ?? "kullanıcı").slice(0, 10).join("");

    const saveText = (id: string, key: "hello" | "message", value: string) => {
        // Vencord ayar deposuna düz (proxy olmayan) nesne yazılmalı
        const next = JSON.parse(JSON.stringify(texts));
        next[id] = { ...next[id], [key]: value };
        settings.store.welcomeTexts = next;
    };

    return (
        <div>
            <Heading className={Margins.bottom8}>👋 Açılış ekranı</Heading>
            <Paragraph className={Margins.bottom8}>
                Selam ve mesaj, hangi efekti seçersen seç günün saatine göre değişir. Resmin üzerine gelince efekt oynar, tıklayınca seçilir.
            </Paragraph>
            <Button size="small" className={Margins.bottom16} onClick={() => playWelcomeSplash()}>▶ Şimdi önizle</Button>

            <Heading className={Margins.bottom8}>Kullanıcı adı efekti</Heading>
            <div className="vc-ticket-splash-picker">
                {EFFECTS.map(e => (
                    <SplashTile key={e.id} label={e.label} selected={effect === e.id} onClick={() => { settings.store.welcomeEffect = e.id; }}>
                        {live => (
                            <>
                                <EffectArt choice={e.id} name={name} live={live} />
                                <ChoiceBadge id={e.id} />
                            </>
                        )}
                    </SplashTile>
                ))}
            </div>

            <Heading className={Margins.bottom8}>Avatar efekti</Heading>
            <div className="vc-ticket-splash-picker">
                {AVATARS.map(a => (
                    <SplashTile key={a.id} label={a.label} selected={avatar === a.id} onClick={() => { settings.store.welcomeAvatar = a.id; }}>
                        {live => (
                            <>
                                <AvatarArt choice={a.id} live={live} />
                                <ChoiceBadge id={a.id} />
                            </>
                        )}
                    </SplashTile>
                ))}
            </div>

            <Heading className={Margins.bottom8}>Selam ve mesajlar</Heading>
            <Paragraph className={Margins.bottom8}>
                Boş bırakırsan hazır yazılar kullanılır; hazır mesajlar her açılışta değişir.
            </Paragraph>
            <div className="vc-ticket-splash-texts">
                {PERIODS.flatMap(p => [
                    <span key={p.id} className="vc-ticket-splash-texts-when">
                        {p.label}
                        <small>{String(p.from).padStart(2, "0")}:00 – {String(p.to).padStart(2, "0")}:00</small>
                    </span>,
                    <TextInput key={p.id + "-h"} aria-label={`${p.label} selamı`} maxLength={40} placeholder={p.hello} value={texts[p.id]?.hello ?? ""} onChange={(v: string) => saveText(p.id, "hello", v)} />,
                    <TextInput key={p.id + "-m"} aria-label={`${p.label} mesajı`} maxLength={120} placeholder={p.messages[0]} value={texts[p.id]?.message ?? ""} onChange={(v: string) => saveText(p.id, "message", v)} />,
                ])}
            </div>
            <Button size="small" variant="secondary" onClick={() => { settings.store.welcomeTexts = {}; }}>Hazır yazılara dön</Button>
        </div>
    );
}

function ActiveGuildInfo() {
    const name = useStateFromStores([GuildStore], () => GuildStore.getGuild(ONLY_GUILD_ID)?.name ?? null);
    return (
        <div className="vc-ticket-replied-guild-setting">
            <Heading className={Margins.bottom8}>Aktif sunucu</Heading>
            <Paragraph>
                {name
                    ? `Eklenti yalnızca "${name}" sunucusunda çalışır.`
                    : `Eklenti yalnızca ${ONLY_GUILD_ID} kimlikli sunucuda çalışır; bu hesap o sunucuda değil.`}
            </Paragraph>
        </div>
    );
}

function StaffRolePickerSetting() {
    const staffRoles = settings.use(["staffRoles"]).staffRoles || {};
    const [query, setQuery] = useState("");

    const groups = useStateFromStores([GuildStore, GuildRoleStore], () => {
        const out: { id: string; name: string; roles: { id: string; name: string; colorString: string | null; }[]; }[] = [];
        for (const id of [ONLY_GUILD_ID]) {
            const guild = GuildStore.getGuild(id);
            if (!guild) continue;
            const roles = GuildRoleStore.getSortedRoles(id)
                .filter(r => r.id !== id)
                .slice()
                .reverse()
                .map(r => ({ id: r.id, name: r.name, colorString: r.colorString ?? null }));
            out.push({ id: guild.id, name: guild.name, roles });
        }
        return out;
    });

    const q = norm(query);
    const filteredGroups = groups
        .map(g => ({
            ...g,
            roles: !q
                ? g.roles
                : g.roles.filter(r =>
                    norm(r.name).includes(q)
                    || r.id.includes(query.trim())
                    || norm(g.name).includes(q)
                ),
        }))
        .filter(g => g.roles.length > 0 || (!q && true));

    const setRoles = (next: RoleMap) => {
        settings.store.staffRoles = next;
        persist();
    };

    const toggle = (roleId: string, on: boolean) => {
        const next = { ...staffRoles };
        if (on) next[roleId] = true;
        else delete next[roleId];
        setRoles(next);
    };

    const visibleRoles = filteredGroups.flatMap(g => g.roles);

    return (
        <div className="vc-ticket-replied-guild-setting">
            <Heading className={Margins.bottom8}>Staff rolleri</Heading>
            <Paragraph className={Margins.bottom8}>
                Bu rollere sahip üyeler staff sayılır (yetki kontrolüne ek).
            </Paragraph>
            {!groups.length ? (
                <Paragraph style={{ opacity: 0.7 }}>Bu hesap eklentinin çalıştığı sunucuda değil.</Paragraph>
            ) : (
                <>
                    <TextInput
                        className={Margins.bottom8}
                        placeholder="Rol ara (isim, sunucu veya ID)"
                        value={query}
                        onChange={setQuery}
                    />
                    <div className="vc-ticket-replied-guild-actions">
                        <button
                            type="button"
                            onClick={() => {
                                const next = { ...staffRoles };
                                for (const r of visibleRoles) next[r.id] = true;
                                setRoles(next);
                            }}
                        >
                            {query.trim() ? "Filtrelenenleri seç" : "Görünenleri seç"}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                if (!query.trim()) {
                                    setRoles({});
                                    return;
                                }
                                const next = { ...staffRoles };
                                for (const r of visibleRoles) delete next[r.id];
                                setRoles(next);
                            }}
                        >
                            {query.trim() ? "Filtrelenenleri temizle" : "Rolleri temizle"}
                        </button>
                    </div>
                    {filteredGroups.map(group => (
                        <div key={group.id} className="vc-ticket-replied-role-guild">
                            <Heading className={Margins.bottom8}>{group.name}</Heading>
                            <div className="vc-ticket-replied-guild-list">
                                {group.roles.map(role => {
                                    const checked = !!staffRoles[role.id];
                                    const color = role.colorString || "#99aab5";
                                    return (
                                        <label key={role.id} className="vc-ticket-replied-guild-row">
                                            <Checkbox
                                                value={checked}
                                                onChange={(_, v) => toggle(role.id, !!v)}
                                                size={20}
                                            />
                                            <span
                                                className="vc-ticket-replied-role-dot"
                                                style={{ background: color }}
                                            />
                                            <span style={{ color }}>{role.name}</span>
                                        </label>
                                    );
                                })}
                                {!group.roles.length && (
                                    <Paragraph style={{ opacity: 0.7 }}>Sonuç yok.</Paragraph>
                                )}
                            </div>
                        </div>
                    ))}
                </>
            )}
            <Paragraph className={Margins.top8} style={{ opacity: 0.7 }}>
                Seçili: {Object.keys(staffRoles).length} rol
                {query.trim() ? ` · Gösterilen: ${visibleRoles.length}` : ""}
            </Paragraph>
        </div>
    );
}

const UpdateNative = () => VencordNative.pluginHelpers.TicketReplied as PluginNative<typeof import("./native")>;

const REPAIR_CMD = `irm https://raw.githubusercontent.com/${PLUGIN_REPO}/main/repair.ps1 | iex`;
const NATIVE_BROKEN_MSG = "Güncelleme motoru bu kurulumda yok. Aşağıdan onarım komutunu kopyalayıp PowerShell'de çalıştır (portable şart değil).";

function nativeReady() {
    const n: any = UpdateNative();
    return typeof n?.checkPluginUpdate === "function" && typeof n?.installPluginUpdate === "function";
}

function UpdatePanel() {
    const [busy, setBusy] = useState(false);
    const [newer, setNewer] = useState(false);
    const [broken, setBroken] = useState(false);
    const [status, setStatus] = useState(`Kurulu sürüm: ${PLUGIN_VERSION}`);
    const [isNew, setIsNew] = useState(false);
    useEffect(() => { isRecentlyUpdated().then(setIsNew, () => { /* yut */ }); }, []);

    const copyRepair = async () => {
        await copyWithToast(REPAIR_CMD, "Onarım komutu kopyalandı");
        setStatus("Komut kopyalandı. Win+X → Windows PowerShell → yapıştır → Enter. Bitince Discord'u tamamen kapatıp aç.");
    };

    const openRepairHelp = () => {
        try {
            VencordNative.native.openExternal(`https://github.com/${PLUGIN_REPO}#onarim`);
        } catch {
            VencordNative.native.openExternal(`https://github.com/${PLUGIN_REPO}`);
        }
    };

    const check = async () => {
        setBusy(true);
        try {
            if (!nativeReady()) {
                setBroken(true);
                setNewer(false);
                setStatus(NATIVE_BROKEN_MSG);
                return;
            }
            setBroken(false);
            const info = await UpdateNative().checkPluginUpdate({ currentVersion: PLUGIN_VERSION });
            setNewer(!!info.newer);
            setStatus(info.newer
                ? `Yeni sürüm var: ${info.remoteVersion} (kurulu: ${info.currentVersion})${info.notes ? " — " + info.notes : ""}`
                : `Güncel: ${info.currentVersion}`);
        } catch (e: any) {
            setNewer(false);
            const msg = String(e?.message ?? e);
            const isNativeGap = /is not a function|undefined/i.test(msg);
            setBroken(isNativeGap);
            setStatus(isNativeGap ? NATIVE_BROKEN_MSG : "Kontrol başarısız: " + msg);
        } finally {
            setBusy(false);
        }
    };

    // force: sürüm aynı olsa da GitHub'daki sürümü yeniden indirip derle (onarım / güncelleyici testi)
    const install = (force = false) => {
        if (!nativeReady()) {
            setBroken(true);
            setStatus(NATIVE_BROKEN_MSG);
            return;
        }
        Alerts.show({
            title: force ? "TicketReplied yeniden kur" : "TicketReplied güncelle",
            body: (force
                ? "GitHub'daki güncel sürüm (aynı sürüm olsa bile) yeniden indirilecek"
                : "GitHub'daki yeni sürüm indirilecek")
                + ", Vencord yeniden derlenecek ve Discord yeniden başlatılacak. (Açık başka Discord sürümleri — PTB/Canary — elle yeniden açılmalı.)",
            confirmText: force ? "Yeniden kur" : "Güncelle",
            cancelText: "Vazgeç",
            onConfirm: async () => {
                setBusy(true);
                setStatus("İndiriliyor ve derleniyor (1-2 dakika sürebilir, Discord'u kapatma)...");
                try {
                    const res = await UpdateNative().installPluginUpdate({ currentVersion: PLUGIN_VERSION, force });
                    if (!res?.ok) {
                        const r: any = res;
                        setNewer(r?.reason !== "already-latest");
                        setStatus(r?.reason === "already-latest"
                            ? `Güncel: ${PLUGIN_VERSION}`
                            : `Güncelleme başlatılamadı: ${r?.detail ?? r?.reason ?? "bilinmeyen hata"}${r?.logFile ? " · Günlük: " + r.logFile : ""}`);
                        setBusy(false);
                        return;
                    }
                    setStatus(`${res.remoteVersion} derlendi. Discord yeniden başlatılıyor...`);
                    await UpdateNative().relaunchDiscord();
                } catch (e: any) {
                    setBusy(false);
                    const msg = String(e?.message ?? e);
                    const isNativeGap = /is not a function|undefined/i.test(msg);
                    setBroken(isNativeGap);
                    setStatus(isNativeGap ? NATIVE_BROKEN_MSG : "Güncelleme başarısız: " + msg);
                }
            }
        });
    };

    useEffect(() => { void check(); }, []);

    return (
        <div className="vc-ticket-replied-update">
            <Heading className={Margins.bottom8}>TicketReplied güncelleme</Heading>
            <Paragraph className={Margins.bottom8}>
                Kaynak: github.com/{PLUGIN_REPO}
            </Paragraph>
            <Paragraph className={Margins.bottom8}>
                {status}
                {isNew && <span className="vc-ticket-new-badge" title="Bu sürüme yakın zamanda güncellendi">YENİ</span>}
            </Paragraph>
            {PLUGIN_NOTES && (
                <Paragraph className={Margins.bottom8}>
                    <b>{PLUGIN_VERSION} yenilikleri:</b> {PLUGIN_NOTES}
                </Paragraph>
            )}
            <div className="vc-ticket-replied-update-actions">
                <Button size="small" variant="secondary" disabled={busy} onClick={() => { void check(); }}>
                    Güncellemeyi kontrol et
                </Button>
                <Button size="small" variant="primary" disabled={busy || broken || !newer} onClick={() => install()}>
                    Güncelle
                </Button>
                <Button size="small" variant="secondary" disabled={busy || broken} onClick={() => install(true)}>
                    Yeniden kur
                </Button>
                {broken && (
                    <>
                        <Button size="small" variant="primary" disabled={busy} onClick={() => { void copyRepair(); }}>
                            Onarım komutunu kopyala
                        </Button>
                        <Button size="small" variant="secondary" disabled={busy} onClick={openRepairHelp}>
                            Yardım
                        </Button>
                    </>
                )}
            </div>
            {broken && (
                <Paragraph className={Margins.top8} style={{ opacity: 0.85 }}>
                    PowerShell'de çalıştırılacak komut: <code>{REPAIR_CMD}</code>
                </Paragraph>
            )}
        </div>
    );
}

export const settings = definePluginSettings({
    updateUI: {
        type: OptionType.COMPONENT,
        component: UpdatePanel,
    },
    // UI — değer tutmaz, CUSTOM store'u düzenler
    enabledGuildsUI: {
        type: OptionType.COMPONENT,
        component: ActiveGuildInfo,
    },
    staffRolesUI: {
        type: OptionType.COMPONENT,
        component: StaffRolePickerSetting,
    },
    prefix: {
        type: OptionType.STRING,
        description: "İşaretlenecek kanal adı öneki (küçük/büyük harf duyarsız)",
        default: "ticket-",
    },
    requireNumber: {
        type: OptionType.BOOLEAN,
        description: "Sadece önekten sonra numara gelen kanallar (ticket-123). ticket-olustur gibi kanalları atlar",
        default: true,
    },
    showNone: {
        type: OptionType.BOOLEAN,
        description: "Hiç cevap verilmeyen ticket'ları kırmızı göster",
        default: true,
    },
    noneColorUI: {
        type: OptionType.COMPONENT,
        component: NoneColorSetting,
    },
    highlightColorUI: {
        type: OptionType.COMPONENT,
        component: HighlightColorSetting,
    },
    staffColorUI: {
        type: OptionType.COMPONENT,
        component: StaffColorSetting,
    },
    attentionColorUI: {
        type: OptionType.COMPONENT,
        component: AttentionColorSetting,
    },
    attentionOtherColorUI: {
        type: OptionType.COMPONENT,
        component: AttentionOtherColorSetting,
    },
    showButton: {
        type: OptionType.BOOLEAN,
        description: "Son hareket bot butonuna basılmaksa ayrı renkte göster",
        default: true,
    },
    buttonColorUI: {
        type: OptionType.COMPONENT,
        component: ButtonColorSetting,
    },
    buttonStaffColorUI: {
        type: OptionType.COMPONENT,
        component: ButtonStaffColorSetting,
    },
    usePermissionStaff: {
        type: OptionType.BOOLEAN,
        description: "Yetki ile staff say (yönetici / mesaj yönet / kick-ban vb.)",
        default: true,
    },
    effectStyle: {
        type: OptionType.SELECT,
        description: "Kanal listesi görünüm stili",
        options: [
            { label: "Subtle — ince çizgi + dolgu", value: "subtle" },
            { label: "Bold — kalın kenar + dolgu", value: "bold" },
            { label: "Glow — parıltı + nabız ikon", value: "glow", default: true },
            { label: "Neon — güçlü glow + outline", value: "neon" },
        ],
        onChange: () => applyTicketTheme(),
    },
    showClosed: {
        type: OptionType.BOOLEAN,
        description: "Kapanış mesajı atılan ticket'ları ayrı renkte göster",
        default: true,
    },
    closingPhrases: {
        type: OptionType.STRING,
        description: "Kapanış mesajı sayılacak ifadeler (virgülle ayır; büyük/küçük harf ve kesme işareti önemsiz)",
        default: "ticketı sonlandırıyorum, ticketi sonlandırıyorum, için kapatıyorum, tekrar ticket açabilirsiniz, yeniden ticket açabilirsiniz",
    },
    botClosingPhrases: {
        type: OptionType.STRING,
        description: "Botun otomatik kapanış/sonlandırma mesajı sayılacak ifadeler (embed/kart metninden; virgülle ayır)",
        default: "sonlandırılacaktır, ticket yanıt bekleniyor, yeniden ticket oluşturabilirsiniz",
    },
    noClosePhrases: {
        type: OptionType.STRING,
        description: "🛡️ KAPATMA KORUMASI: bu ifadelerden biri tickette (yetkili/müşteri mesajında) geçerse toplu/otomatik kapatma o tickete DOKUNMAZ. \"kapatmayın / kapamayın / kapatılmasın\" gibi kapatma-olumsuz çekimleri ZATEN otomatik yakalanır (yazım/devrik farkları dahil); buraya SADECE ek ifadeler yaz. Sabitler de korunur. Virgülle ayır.",
        default: "açık kalsın, acik kalsin, dokunmayın, dokunmasın, silmeyin, beklesin, bekletin, do not close, dont close",
    },
    protectRenamed: {
        type: OptionType.BOOLEAN,
        description: "🛡️ ADI DEĞİŞTİRİLEN TİCKETLERİ KORU: adı varsayılandan (ör. ticket-30941) farklı olan — yani elle yeniden adlandırılmış — ticketleri önemli say; toplu/otomatik kapatma bunlara dokunmaz ve satırda 🛡️ gösterir.",
        default: true,
    },
    closeAfterUI: {
        type: OptionType.COMPONENT,
        component: CloseAfterSetting,
    },
    closeAfterAmount: {
        type: OptionType.CUSTOM,
        default: 1,
    },
    closeAfterUnit: {
        type: OptionType.CUSTOM,
        default: "hours",
    },
    // Eski varsayılan (0 / dakika) bir kez 1 saate çekilir; sonra kullanıcı 0 yazarsa kalır
    closeAfterDefaultHour: {
        type: OptionType.CUSTOM,
        default: false,
    },
    ticketAutoClose: {
        type: OptionType.BOOLEAN,
        description: "⚙️ OTOMATİK KAPATMA: senin /close ile kapattığın tickette otomatik Transcript al (onay beklenir, silme AYRI anahtarda)",
        default: false,
    },
    ticketAutoDelete: {
        type: OptionType.BOOLEAN,
        description: "🗑️ OTOMATİK SİL: Transcript 'saved' onayı GELİNCE ticketi otomatik sil (GERİ ALINAMAZ). Önce üstteki ile transcript'i test et, güvenince aç.",
        default: false,
    },
    ttTranscriptSavedPhrase: {
        type: OptionType.STRING,
        description: "Transcript'in alındığını doğrulayan ifade (bu görülmeden ASLA silinmez)",
        default: "transcript saved to",
    },
    ttTranscriptLabel: {
        type: OptionType.STRING,
        description: "Transcript düğmesinin yazısı (Ticket Tool paneli)",
        default: "Transcript",
    },
    ttDeleteLabel: {
        type: OptionType.STRING,
        description: "Sil düğmesinin yazısı (Ticket Tool paneli)",
        default: "Delete",
    },
    ttTimeoutSec: {
        type: OptionType.STRING,
        description: "Transcript onayı için en fazla bekleme (saniye). Süre dolarsa silme YAPILMAZ.",
        default: "25",
    },
    ttClosedPrefix: {
        type: OptionType.STRING,
        description: "Kapatılan ticket kanalının adının başı (Ticket Tool /close sonrası kanalı böyle adlandırır)",
        default: "closed",
    },
    ttCloseLabel: {
        type: OptionType.STRING,
        description: "Kapat düğmesinin yazıları, virgülle (karşılama mesajı ve \"emin misin?\" onayı). Close ve Kapat her zaman tanınır.",
        default: "Close, Kapat",
    },
    ttBackupBeforeDelete: {
        type: OptionType.BOOLEAN,
        description: "💾 SİLMEDEN ÖNCE YEDEKLE: Ticket Tool transcript dosyasını diske indir; yedek alınamazsa ticket SİLİNMEZ (ne olur ne olmaz)",
        default: true,
    },
    welcomeSplash: {
        type: OptionType.BOOLEAN,
        description: "👋 Discord açıldığında kullanıcı adını ekranda animasyonla göster",
        default: true,
    },
    welcomeUI: {
        type: OptionType.COMPONENT,
        component: WelcomeSplashSetting,
    },
    welcomeEffect: {
        type: OptionType.CUSTOM,
        default: DEFAULT_EFFECT as EffectChoice,
    },
    welcomeAvatar: {
        type: OptionType.CUSTOM,
        default: "auto" as AvatarChoice,
    },
    welcomeTexts: {
        type: OptionType.CUSTOM,
        default: {} as SplashTexts,
    },
    updateCheckMinutes: {
        type: OptionType.NUMBER,
        description: "⬆️ Güncelleme kontrol aralığı (dakika). 0 = yalnız Discord açılışında kontrol eder. Aralıklı kontrol için en az 10 yaz (ör. 30).",
        default: 0,
    },
    // Eski varsayılan (30) bir kez 0'a çekilir; sonra kullanıcı 30 yazarsa kalır
    updateCheckMigrated: {
        type: OptionType.CUSTOM,
        default: false,
    },
    ttBackupDir: {
        type: OptionType.STRING,
        description: "Yedek klasörü (boş = Masaüstü\\ticket-yedek). Tam yol yazabilirsin, ör: D:\\ticket-yedek",
        default: "",
    },
    closedColorUI: {
        type: OptionType.COMPONENT,
        component: ClosedColorSetting,
    },
    showAvatar: {
        type: OptionType.BOOLEAN,
        description: "İkon yerine son yazan / butona basan kişinin profil fotoğrafını göster",
        default: true,
    },
    showTime: {
        type: OptionType.BOOLEAN,
        description: "Son hareketten bu yana geçen süreyi göster (12dk, 3sa)",
        default: true,
    },
    waitWarnMinutes: {
        type: OptionType.NUMBER,
        description: "Müşteri bu kadar dakikadan uzun beklerse süreyi kırmızı ve yanıp sönen yap",
        default: 30,
    },
    showCard: {
        type: OptionType.BOOLEAN,
        description: "Satırın üzerine gelince son hareketleri gösteren bilgi kartı",
        default: true,
    },
    showCounter: {
        type: OptionType.BOOLEAN,
        description: "Ticket kategorisinin yanında durum sayacı göster (masa kapalıyken görünür)",
        default: true,
    },
    sidebarSortBar: {
        type: OptionType.BOOLEAN,
        description: "Ticket kategorisi başlığı altında sıralama çubuğu göster (numara / son cevaba göre yeni-eski). Not: Discord güncellemelerinde etkisiz kalabilir.",
        default: true,
    },
    deskMode: {
        type: OptionType.BOOLEAN,
        description: "Ticket masası: solda sadece staff'ın cevap verdiği ticketler, sağ panelde cevapsız ticketler (sunucu adının yanındaki 'Masa' düğmesiyle de açılır)",
        default: false,
    },
    deskOnlyMine: {
        type: OptionType.BOOLEAN,
        description: "Ticket masasında solda sadece senin ticketlerin görünsün (son cevap veren staff sensen). Kapalıysa her staff'ın baktığı ticketler görünür",
        default: true,
    },
    deskHidePinned: {
        type: OptionType.BOOLEAN,
        description: "Ticket masasında kategorisiz (📌 sabitlenmiş/önemli) ticketleri gizle — bunlarla üst yetkililer ilgileniyor",
        default: true,
    },
    deskPanelWidth: {
        type: OptionType.SLIDER,
        description: "Ticket masası sağ panel genişliği (px)",
        markers: [260, 300, 340, 380, 420],
        default: 320,
        stickToMarkers: false,
    },
    showIcon: {
        type: OptionType.BOOLEAN,
        description: "Kanal adının yanında onay ikonu göster",
        default: true,
    },

    // Kalıcı veriler (CUSTOM — restart'ta silinmez)
    staffRoles: {
        type: OptionType.CUSTOM,
        default: {} as RoleMap,
    },
    highlightColor: {
        type: OptionType.CUSTOM,
        default: "#57f287",
    },
    attentionColor: {
        type: OptionType.CUSTOM,
        default: "#faa61a",
    },
    attentionOtherColor: {
        type: OptionType.CUSTOM,
        default: "#e8d44d",
    },
    noneColor: {
        type: OptionType.CUSTOM,
        default: "#ed4245",
    },
    staffColor: {
        type: OptionType.CUSTOM,
        default: "#5865f2",
    },
    buttonColor: {
        type: OptionType.CUSTOM,
        default: "#eb459e",
    },
    buttonStaffColor: {
        type: OptionType.CUSTOM,
        default: "#9b59b6",
    },
    closedColor: {
        type: OptionType.CUSTOM,
        default: "#80848e",
    },
    // Sidebar ticket sıralama modu: "number" | "reply-new" | "reply-old"
    sidebarSort: {
        type: OptionType.CUSTOM,
        default: "number",
    },
    quickChannel: {
        type: OptionType.STRING,
        description: "Masadaki hızlı erişim kanalları (masadan \"+ Ekle\" ile de eklenir). Virgülle birden çok; istersen \"Etiket=kanal-adı\". Boş = kapalı.",
        default: "ex-talep",
    },
    // Eski sürümden kalma; artık kullanılmıyor (başlangıçta temizlenir)
    repliedChannels: {
        type: OptionType.CUSTOM,
        default: {} as RepliedMap,
    },
    // Yerel (sadece bu cihazda / bu kullanıcıda görünen) ticket sabitleme — { channelId: true }
    localPins: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, true>,
    },
    // Yerel ticket adı (sadece bende görünür, sunucuda kanal adını değiştirmez) — { channelId: "ad" }
    localNames: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, string>,
    },
});
