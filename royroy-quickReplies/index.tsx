/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { definePluginSettings } from "@api/Settings";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { insertTextIntoChatInputBox } from "@utils/discord";
import { closeModal, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { IconComponent, OptionType } from "@utils/types";
import { RenderModalProps } from "@vencord/discord-types";
import { findStoreLazy } from "@webpack";
import { ComponentDispatch, ContextMenuApi, Forms, Menu, Modal, SelectedChannelStore, TextArea, TextInput, useEffect, useRef, useState, useStateFromStores } from "@webpack/common";

import managedStyle from "./styles.css?managed";

const DraftStore = findStoreLazy("DraftStore");

interface Reply {
    id: string;
    title: string;
    shortcut: string;
    text: string;
}

// Dağıtım sürümü BOŞ gelir: yükleyen kişi kendi cevaplarını ekler.
const DEFAULT_REPLIES: Reply[] = [];

/** Kısayol karşılaştırması: büyük/küçük harf ve ı/i farkı önemsiz (";YANITYOK" = ";yanıtyok" = ";yanityok") */
const normKey = (s: string) => (s || "").trim().toLocaleLowerCase("tr").replace(/ı/g, "i");

const newId = () => Math.random().toString(36).slice(2, 10);

// Modal kapanınca focus-trap odağı 📋 düğmesine geri verir; Enter o düğmeye basıp pencereyi
// yeniden açar. Odağı mesaj kutusuna GERİ ALIYORUZ (birkaç kez deneyerek restore'u geçmek için).
function focusChatBox() {
    const run = () => {
        // SADECE mesaj yazma kutusunun içindeki editör; sayfadaki arama kutusu değil
        const box = document.querySelector('[class*="channelTextArea"]');
        const el = box?.querySelector('[data-slate-editor="true"], [role="textbox"], [contenteditable="true"]') as HTMLElement | null;
        if (el && document.activeElement !== el) el.focus();
    };
    // modal kapanıp focus-trap düğmeye odağı geri verdikten SONRA kutuya al (birkaç kez dene)
    setTimeout(run, 0);
    setTimeout(run, 60);
    setTimeout(run, 160);
}

/** Ayar nesneleri Vencord'un proxy'si; olduğu gibi geri yazılırsa diske kaydederken "could not be cloned" hatası verir. */
function saveReplies(list: Reply[]) {
    settings.store.replies = list.map(r => ({ id: String(r.id), title: String(r.title ?? ""), shortcut: String(r.shortcut ?? ""), text: String(r.text ?? "") }));
}

function RepliesEditor() {
    const { replies } = settings.use(["replies"]);
    const list: Reply[] = replies ?? [];
    const [openId, setOpenId] = useState<string | null>(null);

    const save = (next: Reply[]) => saveReplies(next);
    const update = (id: string, patch: Partial<Reply>) => save(list.map(r => r.id === id ? { ...r, ...patch } : r));
    const remove = (id: string) => save(list.filter(r => r.id !== id));
    const move = (i: number, d: number) => {
        const j = i + d;
        if (j < 0 || j >= list.length) return;
        const next = list.slice();
        [next[i], next[j]] = [next[j], next[i]];
        save(next);
    };

    const shortcutCounts = new Map<string, number>();
    for (const r of list) {
        const k = normKey(r.shortcut);
        if (k) shortcutCounts.set(k, (shortcutCounts.get(k) ?? 0) + 1);
    }

    return (
        <div className="vc-qr-editor">
            <Heading className={Margins.bottom8}>Hazır cevaplar</Heading>
            <Paragraph className={Margins.bottom8}>
                Mesaj kutusundaki 📋 düğmesinden seçebilir ya da kısayolu tek başına yazıp Enter'a basabilirsin
                (örn. <code>!kapat</code>). Başlığa tıklayınca metni düzenleyebilirsin.
                Mesaj kutusuna <code>!</code> yazınca sık kullanılanlar üstte olacak şekilde menü açılır.
            </Paragraph>

            {list.map((r, i) => {
                const dup = r.shortcut.trim() && (shortcutCounts.get(normKey(r.shortcut)) ?? 0) > 1;
                const open = openId === r.id;
                return (
                    <div key={r.id} className="vc-qr-item">
                        <div className="vc-qr-row">
                            <button type="button" className="vc-qr-toggle" onClick={() => setOpenId(open ? null : r.id)}>
                                {open ? "▾" : "▸"} {r.title || "(başlıksız)"}
                                {r.shortcut && <span className="vc-qr-short">{r.shortcut}</span>}
                            </button>
                            <button type="button" title="Yukarı" onClick={() => move(i, -1)}>↑</button>
                            <button type="button" title="Aşağı" onClick={() => move(i, 1)}>↓</button>
                            <button type="button" title="Sil" className="vc-qr-del" onClick={() => remove(r.id)}>Sil</button>
                        </div>
                        {open && (
                            <div className="vc-qr-fields">
                                <TextInput placeholder="Başlık (menüde görünür)" value={r.title} onChange={v => update(r.id, { title: v })} />
                                <TextInput placeholder="Kısayol (örn. ;kapat) — boş bırakılabilir" value={r.shortcut} onChange={v => update(r.id, { shortcut: v })} />
                                {dup && <Paragraph className="vc-qr-warn">Bu kısayol başka bir cevapta da var; ilki kullanılır.</Paragraph>}
                                <TextArea placeholder="Gönderilecek metin" value={r.text} rows={5} autosize onChange={v => update(r.id, { text: v })} />
                            </div>
                        )}
                    </div>
                );
            })}

            <div className="vc-qr-actions">
                <button
                    type="button"
                    onClick={() => {
                        const r = { id: newId(), title: "Yeni cevap", shortcut: "", text: "" };
                        save([...list, r]);
                        setOpenId(r.id);
                    }}
                >
                    + Yeni cevap ekle
                </button>
            </div>
        </div>
    );
}

const settings = definePluginSettings({
    editor: {
        type: OptionType.COMPONENT,
        component: RepliesEditor,
    },
    replies: {
        type: OptionType.CUSTOM,
        default: DEFAULT_REPLIES,
    },
    uses: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, number>,
    },
    sections: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, number>,
    },
    sectionDefs: {
        type: OptionType.CUSTOM,
        default: [{ id: "s1", name: "Bölüm 1" }, { id: "s2", name: "Bölüm 2" }, { id: "s3", name: "Bölüm 3" }],
    },
    place: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, { s: string; o: number; }>,
    },
});

// ---- Bölümler (dinamik) + yerleşim/sıra ----
// "yeni" = silinemez son kova; tanımsız/geçersiz yerleşimler buraya düşer.
type SectionDef = { id: string; name: string; color?: string; };
const YENI = "yeni";
const SECTION_COLORS = ["#5865f2", "#3ba55d", "#faa61a", "#ed4245", "#eb459e", "#1abc9c", "#9b59b6", "#e67e22"];
const getSectionDefs = (): SectionDef[] => {
    const d = settings.store.sectionDefs;
    return Array.isArray(d) && d.length
        ? d.map((x: any) => ({ id: String(x.id), name: String(x.name), ...(x.color ? { color: String(x.color) } : {}) }))
        : [{ id: "s1", name: "Bölüm 1" }, { id: "s2", name: "Bölüm 2" }, { id: "s3", name: "Bölüm 3" }];
};
const setSectionDefs = (defs: SectionDef[]) => {
    settings.store.sectionDefs = defs.map(d => ({ id: String(d.id), name: String(d.name), ...(d.color ? { color: String(d.color) } : {}) }));
};
const colorOf = (sec: string): string | undefined => getSectionDefs().find(d => d.id === sec)?.color;
// place HER ZAMAN düz (proxy olmayan) nesnelerle yazılmalı; aksi halde diske kaydederken
// "could not be cloned" olur, kayıt sessizce başarısız olur ve HİÇBİR ayar kalıcı olmaz.
function writePlace(p: Record<string, { s: string; o: number; }>) {
    const clean: Record<string, { s: string; o: number; }> = {};
    for (const [k, v] of Object.entries(p)) if (v) clean[k] = { s: String(v.s), o: Number(v.o) };
    settings.store.place = clean;
}

const resolveSec = (id: string, validIds: Set<string>): string => {
    const p = (settings.store.place ?? {})[id];
    return p && validIds.has(p.s) ? p.s : YENI;
};
// bir bölümdeki cevap id'leri, sıra numarasına göre
const orderedOf = (sec: string, all: Reply[], validIds: Set<string>): string[] => {
    const place = settings.store.place ?? {};
    return all.filter(r => resolveSec(r.id, validIds) === sec)
        .map(r => r.id)
        .sort((a, b) => (place[a]?.o ?? 1e9) - (place[b]?.o ?? 1e9));
};
// dragId'yi hedef bölümde beforeId'nin önüne yerleştir (yoksa sona) ve sırayı yeniden yaz
function placeReply(dragId: string, sec: string, beforeId: string | null, all: Reply[], validIds: Set<string>) {
    const cur = orderedOf(sec, all, validIds).filter(id => id !== dragId);
    let idx = beforeId && beforeId !== dragId ? cur.indexOf(beforeId) : cur.length;
    if (idx < 0) idx = cur.length;
    cur.splice(idx, 0, dragId);
    const p: Record<string, { s: string; o: number; }> = { ...(settings.store.place ?? {}) };
    cur.forEach((id, i) => { p[id] = { s: sec, o: i }; });
    writePlace(p);
}
function addSection() {
    const d = getSectionDefs();
    setSectionDefs([...d, { id: newId(), name: "Bölüm " + (d.length + 1) }]);
}
function deleteSection(sid: string) {
    setSectionDefs(getSectionDefs().filter(x => x.id !== sid));
    // içindeki cevaplar silinmez: yerleşimleri kaldırılınca otomatik "Yeni"ye düşer
    const p: Record<string, { s: string; o: number; }> = { ...(settings.store.place ?? {}) };
    let touched = false;
    for (const k of Object.keys(p)) if (p[k]?.s === sid) { delete p[k]; touched = true; }
    if (touched) writePlace(p);
}
function renameSection(sid: string, name: string) {
    // trim YOK: başlıkta boşluk yazılabilsin (her tuşta trim edilirse kelime arası boşluk konamaz)
    setSectionDefs(getSectionDefs().map(x => x.id === sid ? { ...x, name } : x));
}
function setSectionColor(sid: string, color: string) {
    setSectionDefs(getSectionDefs().map(x => x.id === sid ? { ...x, color: color || undefined } : x));
}
// bölümü (sütunu) beforeId'nin önüne taşı (yoksa sona); "yeni" defs'te değil, sona = Yeni'den önce
function reorderSections(dragId: string, beforeId: string | null) {
    const defs = getSectionDefs();
    const moved = defs.find(d => d.id === dragId);
    if (!moved) return;
    const cur = defs.filter(d => d.id !== dragId);
    let idx = beforeId ? cur.findIndex(d => d.id === beforeId) : cur.length;
    if (idx < 0) idx = cur.length;
    cur.splice(idx, 0, moved);
    setSectionDefs(cur);
}

function findByShortcut(content: string) {
    const key = normKey(content);
    if (!key) return null;
    return (settings.store.replies ?? []).find(r => normKey(r.shortcut) && normKey(r.shortcut) === key && r.text.trim()) ?? null;
}

const ClipboardIcon: IconComponent = ({ width = 20, height = 20, className }) => (
    <svg width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M9 2h6a1 1 0 0 1 1 1v1h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2V3a1 1 0 0 1 1-1Zm1 2v2h4V4Zm-3 6v2h10v-2Zm0 4v2h7v-2Z" />
    </svg>
);

/** Mesaj kutusundaki menüden açılan ekle/düzenle penceresi (ayarlara girmeye gerek kalmasın). */
function ReplyModal({ props, reply, close }: { props: RenderModalProps; reply?: Reply; close(): void; }) {
    const [title, setTitle] = useState(reply?.title ?? "");
    const [shortcut, setShortcut] = useState(reply?.shortcut ?? "");
    const [text, setText] = useState(reply?.text ?? "");
    const [error, setError] = useState("");

    const list: Reply[] = settings.store.replies ?? [];
    const dup = shortcut.trim() && list.some(r => r.id !== reply?.id && normKey(r.shortcut) === normKey(shortcut));

    function save() {
        if (!text.trim()) { setError("Gönderilecek metin boş olamaz."); return; }
        const sct = shortcut.trim();
        const sc = sct && !sct.startsWith("!") ? "!" + sct.replace(/^;/, "") : sct;
        const item: Reply = { id: reply?.id ?? newId(), title: title.trim() || text.trim().slice(0, 40), shortcut: sc, text };
        saveReplies(reply
            ? list.map(r => r.id === reply.id ? item : r)
            : [...list, item]);
        close();
    }

    const actions: any[] = [
        { text: "İptal", variant: "secondary", onClick: () => close() },
    ];
    if (reply) {
        actions.push({
            text: "Sil",
            variant: "critical-primary",
            onClick: () => {
                saveReplies(list.filter(r => r.id !== reply.id));
                close();
            }
        });
    }
    actions.push({ text: "Kaydet", variant: "primary", onClick: save });

    return (
        <Modal {...props} title={reply ? "Hazır cevabı düzenle" : "Yeni hazır cevap"} actions={actions}>
            <div className="vc-qr-modal">
                <Heading className={Margins.bottom8}>Başlık (menüde görünür)</Heading>
                <TextInput placeholder="örn. Kapanış (talep yoksa)" value={title} onChange={setTitle} />
                <Heading className={Margins.top16 + " " + Margins.bottom8}>Kısayol (isteğe bağlı)</Heading>
                <TextInput placeholder="örn. !kapat — yazıp Enter'a basınca metin gider" value={shortcut} onChange={setShortcut} />
                {dup && <Paragraph className="vc-qr-warn">Bu kısayol başka bir cevapta da var; ilki kullanılır.</Paragraph>}
                <Heading className={Margins.top16 + " " + Margins.bottom8}>Gönderilecek metin</Heading>
                <TextArea placeholder="Mesaj metni" value={text} rows={6} autosize onChange={v => { setText(v); setError(""); }} />
                {error && <Paragraph className="vc-qr-warn">{error}</Paragraph>}
            </div>
        </Modal>
    );
}

function openReplyModal(reply?: Reply) {
    let key: string | undefined;
    let done = false;
    // Discord'un onClose'u bazen pencereyi kapatmıyor: anahtarla da kapat
    const close = (props?: RenderModalProps) => {
        if (done) return;
        done = true;
        try { props?.onClose(); } catch { /* yoksay */ }
        if (key) closeModal(key);
    };
    key = openModal(props => <ReplyModal props={props} reply={reply} close={() => close(props)} />);
}

/** Mesaj kutusu menüsünden açılan sıralama penceresi (ayarlara girmeden sırayı ↑↓ ile değiştir). */
function ReorderModal({ props, close }: { props: RenderModalProps; close(): void; }) {
    const { replies } = settings.use(["replies"]);
    const list: Reply[] = replies ?? [];
    const move = (i: number, d: number) => {
        const j = i + d;
        if (j < 0 || j >= list.length) return;
        const next = list.slice();
        [next[i], next[j]] = [next[j], next[i]];
        saveReplies(next);
    };
    return (
        <Modal {...props} title="Hazır cevap sıralaması" actions={[{ text: "Kapat", variant: "primary", onClick: () => close() }]}>
            <div className="vc-qr-reorder">
                <Paragraph className={Margins.bottom8}>↑ / ↓ ile sırayı değiştir. Bu sıra menüde ve kısayol listesinde geçerlidir.</Paragraph>
                {list.map((r, i) => (
                    <div key={r.id} className="vc-qr-reorder-row">
                        <span className="vc-qr-reorder-title">{r.title || r.text.slice(0, 40)}</span>
                        {r.shortcut && <span className="vc-qr-short">{r.shortcut}</span>}
                        <button type="button" title="Yukarı" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                        <button type="button" title="Aşağı" disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</button>
                    </div>
                ))}
            </div>
        </Modal>
    );
}

function openReorderModal() {
    let key: string | undefined;
    let done = false;
    const close = (p?: RenderModalProps) => {
        if (done) return;
        done = true;
        try { p?.onClose(); } catch { /* yoksay */ }
        if (key) closeModal(key);
    };
    key = openModal(p => <ReorderModal props={p} close={() => close(p)} />);
}

/** 📋 düğmesinden açılan 4 bölümlü pencere: tıkla = kutuya ekle, uzun bas = başka bölüme taşı, ✎ = düzenle. */
function RepliesWindow({ props, close }: { props: RenderModalProps; close(): void; }) {
    const { replies, place, sectionDefs } = settings.use(["replies", "place", "sectionDefs"]);
    void place; void sectionDefs; // yerleşim/bölüm değişince yeniden çizilsin diye izleniyor
    const all = (replies ?? []).filter(r => r.text.trim());
    const defs = getSectionDefs();
    const validIds = new Set<string>([...defs.map(d => d.id), YENI]);

    const [dragId, setDragId] = useState<string | null>(null);
    const [hint, setHint] = useState<{ sec: string; beforeId: string | null; } | null>(null);
    const [secDrag, setSecDrag] = useState<string | null>(null);        // sürüklenen bölüm (sütun)
    const [secHint, setSecHint] = useState<{ beforeId: string | null; } | null>(null);
    const [editingSec, setEditingSec] = useState<string | null>(null);
    const [, forceTick] = useState(0);
    const refresh = () => forceTick(n => n + 1); // settings.use her zaman tetiklemediği için elle yenile

    const insert = (r: Reply) => {
        const u: Record<string, number> = { ...(settings.store.uses ?? {}) };
        u[r.id] = (u[r.id] ?? 0) + 1;
        settings.store.uses = u;
        insertTextIntoChatInputBox(r.text);
        close();
        focusChatBox(); // Enter mesajı göndersin; odak düğmede kalıp pencereyi tekrar açmasın
    };

    const onDragStartItem = (r: Reply, e: any) => {
        setDragId(r.id);
        try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", r.id); } catch { /* yoksay */ }
    };
    const onDragOverItem = (sec: string, list: Reply[], index: number, e: any) => {
        if (!dragId) return;
        e.preventDefault(); e.stopPropagation();
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        const beforeId = after ? (list[index + 1]?.id ?? null) : list[index].id;
        setHint({ sec, beforeId });
    };
    const colOrder = [...defs.map(d => d.id), YENI];
    const onSecDragStart = (sid: string, e: any) => {
        setSecDrag(sid);
        try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", "sec:" + sid); } catch { /* yoksay */ }
        e.stopPropagation();
    };
    const onSecDragEnd = () => { setSecDrag(null); setSecHint(null); };

    const onDragOverCol = (sec: string, e: any) => {
        if (secDrag) { // bölüm sırası sürükleme (yatay)
            e.preventDefault();
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const after = e.clientX > rect.left + rect.width / 2;
            const pos = colOrder.indexOf(sec);
            const beforeId = after ? (colOrder[pos + 1] ?? null) : sec;
            setSecHint({ beforeId });
            return;
        }
        if (!dragId) return;
        e.preventDefault();
        setHint({ sec, beforeId: null });
    };
    const onDropCol = (sec: string, e: any) => {
        if (secDrag) {
            e.preventDefault();
            const beforeId = secHint ? secHint.beforeId : sec;
            if (beforeId !== secDrag) reorderSections(secDrag, beforeId);
            setSecDrag(null); setSecHint(null); refresh();
            return;
        }
        if (!dragId) return;
        e.preventDefault();
        const beforeId = hint && hint.sec === sec ? hint.beforeId : null;
        placeReply(dragId, sec, beforeId, all, validIds);
        setDragId(null); setHint(null);
    };
    const endDrag = () => { setDragId(null); setHint(null); };

    const columns = [...defs, { id: YENI, name: "Yeni" } as SectionDef].map(d => ({
        id: d.id,
        name: d.name,
        color: d.color,
        deletable: d.id !== YENI,
        list: orderedOf(d.id, all, validIds).map(id => all.find(r => r.id === id)).filter(Boolean) as Reply[],
    }));

    // pencere bölüm sayısına göre genişlesin (ekranı aşmasın)
    const winWidth = Math.min(Math.round((window.innerWidth || 1200) * 0.94), (defs.length + 1) * 212 + 56);

    return (
        <ModalRoot {...props} size={ModalSize.DYNAMIC} className="vc-qr-winroot" style={{ width: winWidth, maxWidth: "94vw" }}>
            <ModalHeader separator={false}>
                <Forms.FormTitle tag="h2" style={{ flex: 1, margin: 0 }}>Hazır cevaplar</Forms.FormTitle>
                <button type="button" className="vc-qr-win-addsec" onClick={() => { addSection(); refresh(); }}>+ Bölüm</button>
                <ModalCloseButton onClick={() => close()} />
            </ModalHeader>
            <ModalContent>
                <div className="vc-qr-win">
                    <div className="vc-qr-win-hint">
                        Tıkla = kutuya ekle · cevabı sürükle = sırala / taşı · bölüm adını sürükle = bölüm sırası · ✎ = ad+renk / düzenle
                    </div>
                    <div className="vc-qr-win-cols">
                        {columns.map(col => (
                            <div
                                key={col.id}
                                className="vc-qr-win-col"
                                data-over={dragId && hint?.sec === col.id ? "1" : "0"}
                                data-secdrag={secDrag === col.id ? "1" : "0"}
                                data-secover={secDrag && (secHint?.beforeId === col.id || (secHint?.beforeId == null && col.id === YENI)) ? "1" : "0"}
                                data-colored={col.color ? "1" : "0"}
                                style={col.color ? ({ ["--sec" as any]: col.color }) : undefined}
                                onDragOver={e => onDragOverCol(col.id, e)}
                                onDrop={e => onDropCol(col.id, e)}
                            >
                                <div className="vc-qr-win-colhead">
                                    {editingSec === col.id ? (
                                        <div className="vc-qr-win-edithead">
                                            <TextInput
                                                value={col.name}
                                                onChange={v => { renameSection(col.id, v); refresh(); }}
                                                placeholder="Bölüm adı"
                                                autoFocus
                                                className="vc-qr-win-rename"
                                            />
                                            <div className="vc-qr-win-swatches">
                                                <button
                                                    type="button" className="vc-qr-win-swatch vc-qr-win-swatch-none"
                                                    title="Renksiz" data-sel={!col.color ? "1" : "0"}
                                                    onClick={() => { setSectionColor(col.id, ""); refresh(); }}
                                                />
                                                {SECTION_COLORS.map(c => (
                                                    <button
                                                        key={c} type="button" className="vc-qr-win-swatch" title="Renk"
                                                        style={{ background: c }} data-sel={col.color === c ? "1" : "0"}
                                                        onClick={() => { setSectionColor(col.id, c); refresh(); }}
                                                    />
                                                ))}
                                                <button type="button" className="vc-qr-win-swatch-done" title="Bitti" onClick={() => setEditingSec(null)}>✓</button>
                                            </div>
                                        </div>
                                    ) : (
                                        <>
                                            <div className="vc-qr-win-coltop">
                                                <span className="vc-qr-win-count">{col.list.length}</span>
                                                {col.deletable && (
                                                    <button
                                                        type="button" className="vc-qr-win-editcol" title="Bölümü düzenle (ad + renk)"
                                                        onClick={() => setEditingSec(col.id)}
                                                    >✎</button>
                                                )}
                                                {col.deletable && (
                                                    <button
                                                        type="button" className="vc-qr-win-delcol"
                                                        title="Bölümü sil (içindeki cevaplar Yeni'ye düşer)"
                                                        onClick={() => { deleteSection(col.id); refresh(); }}
                                                    >×</button>
                                                )}
                                            </div>
                                            <div
                                                className="vc-qr-win-colname"
                                                draggable={col.deletable}
                                                title={col.deletable ? "Sürükle: bölüm sırasını değiştir" : undefined}
                                                onDragStart={col.deletable ? (e => onSecDragStart(col.id, e)) : undefined}
                                                onDragEnd={col.deletable ? onSecDragEnd : undefined}
                                            >{col.name}</div>
                                        </>
                                    )}
                                </div>
                                {col.list.length === 0 && <div className="vc-qr-win-empty">— boş —</div>}
                                {col.list.map((r, index) => (
                                    <div
                                        key={r.id}
                                        className="vc-qr-win-item"
                                        data-drag={dragId === r.id ? "1" : "0"}
                                        draggable
                                        title={r.text.slice(0, 160)}
                                        onDragStart={e => onDragStartItem(r, e)}
                                        onDragEnd={endDrag}
                                        onDragOver={e => onDragOverItem(col.id, col.list, index, e)}
                                        onClick={() => insert(r)}
                                    >
                                        {hint && hint.sec === col.id && hint.beforeId === r.id && <div className="vc-qr-win-ins" />}
                                        <div className="vc-qr-win-row">
                                            <span className="vc-qr-win-title">{r.title || r.text.slice(0, 48)}</span>
                                            <button
                                                type="button" className="vc-qr-win-edit" title="Düzenle"
                                                draggable={false}
                                                onDragStart={e => e.preventDefault()}
                                                onClick={e => { e.stopPropagation(); openReplyModal(r); }}
                                            >✎</button>
                                        </div>
                                        {r.shortcut && <span className="vc-qr-win-sc">{r.shortcut}</span>}
                                    </div>
                                ))}
                                {hint && hint.sec === col.id && hint.beforeId === null && <div className="vc-qr-win-ins" />}
                            </div>
                        ))}
                    </div>
                </div>
            </ModalContent>
            <ModalFooter>
                <div className="vc-qr-win-foot">
                    <button type="button" className="vc-qr-win-fbtn vc-qr-win-fbtn-ghost" onClick={() => openReplyModal()}>+ Yeni cevap ekle</button>
                    <button type="button" className="vc-qr-win-fbtn vc-qr-win-fbtn-primary" onClick={() => close()}>Kapat</button>
                </div>
            </ModalFooter>
        </ModalRoot>
    );
}

function openRepliesWindow() {
    let key: string | undefined;
    let done = false;
    const close = (p?: RenderModalProps) => {
        if (done) return;
        done = true;
        try { p?.onClose(); } catch { /* yoksay */ }
        if (key) closeModal(key);
    };
    key = openModal(p => <RepliesWindow props={p} close={() => close(p)} />);
}

function RepliesMenu() {
    const list = (settings.store.replies ?? []).filter(r => r.text.trim());
    return (
        <Menu.Menu navId="vc-quick-replies" onClose={ContextMenuApi.closeContextMenu} aria-label="Hazır cevaplar">
            {list.length === 0 && (
                <Menu.MenuItem id="vc-qr-empty" label="Henüz hazır cevap yok — aşağıdan ekleyebilirsin" disabled />
            )}
            {list.map(r => (
                <Menu.MenuItem
                    key={r.id}
                    id={"vc-qr-" + r.id}
                    label={r.title || r.text.slice(0, 40)}
                    subtext={r.shortcut || undefined}
                    action={() => insertTextIntoChatInputBox(r.text)}
                />
            ))}
            <Menu.MenuSeparator />
            <Menu.MenuItem id="vc-qr-add" label="+ Yeni cevap ekle" action={() => openReplyModal()} />
            {(settings.store.replies ?? []).length > 1 && (
                <Menu.MenuItem id="vc-qr-reorder" label="↕️ Sıralamayı düzenle" action={() => openReorderModal()} />
            )}
            {list.length > 0 && (
                <Menu.MenuItem id="vc-qr-edit" label="Düzenle / sil">
                    {list.map(r => (
                        <Menu.MenuItem
                            key={r.id}
                            id={"vc-qr-edit-" + r.id}
                            label={r.title || r.text.slice(0, 40)}
                            action={() => openReplyModal(r)}
                        />
                    ))}
                </Menu.MenuItem>
            )}
        </Menu.Menu>
    );
}

/** Mesaj kutusuna "!" yazınca açılan popup: kullanıma göre sık kullanılanlar üstte, yazarak filtrelenir.
 *  Ok tuşlarıyla gezilir, Enter/Tab seçer (seçince kutuya metin yazılır), tıklanabilir. */
function QuickReplyPopup() {
    const channelId = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId());
    const draft: string = useStateFromStores([DraftStore], () => (channelId ? (DraftStore.getDraft(channelId, 0) ?? "") : ""));
    const [sel, setSel] = useState(0);
    const [pos, setPos] = useState<{ left: number; bottom: number; width: number; } | null>(null);
    const acRef = useRef<HTMLDivElement>(null);

    const active = /^\s*!/.test(draft);
    const query = active ? normKey(draft.replace(/^\s*!/, "")) : "";
    const all = (settings.store.replies ?? []).filter(r => r.text.trim());
    const uses: Record<string, number> = settings.store.uses ?? {};
    const popupDefs = getSectionDefs();
    const popupValidIds = new Set<string>([...popupDefs.map(d => d.id), YENI]);
    const secColor = (id: string) => colorOf(resolveSec(id, popupValidIds));
    let items = all;
    if (query) items = all.filter(r =>
        normKey(r.title).includes(query) ||
        normKey(r.shortcut).replace("!", "").includes(query) ||
        normKey(r.text).includes(query));
    items = [...items].sort((a, b) => (uses[b.id] ?? 0) - (uses[a.id] ?? 0)).slice(0, 50);
    const open = active && items.length > 0;

    const pick = (r?: Reply) => {
        if (!r) return;
        const u: Record<string, number> = { ...(settings.store.uses ?? {}) };
        u[r.id] = (u[r.id] ?? 0) + 1;
        settings.store.uses = u;
        ComponentDispatch.dispatchToLastSubscribed("CLEAR_TEXT");
        setTimeout(() => insertTextIntoChatInputBox(r.text), 0);
    };

    // Konumu mesaj kutusunun hemen üstüne hizala
    useEffect(() => {
        if (!open) { setPos(null); return; }
        const measure = () => {
            const ta = document.querySelector('[class*="channelTextArea"]') as HTMLElement | null;
            if (!ta) { setPos(null); return; }
            const r = ta.getBoundingClientRect();
            setPos({ left: r.left, bottom: window.innerHeight - r.top + 6, width: r.width });
        };
        measure();
        window.addEventListener("resize", measure);
        return () => window.removeEventListener("resize", measure);
    }, [open, channelId, draft]);

    useEffect(() => { setSel(0); }, [query, open]);

    // Ok tuşuyla gezerken seçili satırı görünür alana kaydır
    useEffect(() => {
        acRef.current?.querySelector(".vc-qr-ac-sel")?.scrollIntoView({ block: "nearest" });
    }, [sel, open]);

    // Klavye: sadece popup açıkken dinler (kapanınca kaldırılır -> normal gönderimi bozmaz)
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel(s => Math.min(s + 1, items.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setSel(s => Math.max(s - 1, 0)); }
            else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); pick(items[sel]); }
        };
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    }, [open, items, sel]);

    if (!open || !pos) return null;
    return (
        <div className="vc-qr-ac" ref={acRef} style={{ left: pos.left, bottom: pos.bottom, width: pos.width }}>
            <div className="vc-qr-ac-head"><span className="vc-qr-ac-bolt">⚡</span> Hazır cevaplar{query ? <span className="vc-qr-ac-q"> · "{query}"</span> : <span className="vc-qr-ac-sub"> · sık kullanılanlar</span>}</div>
            <div className="vc-qr-ac-list">
                {items.map((r, i) => {
                    const c = secColor(r.id);
                    return (
                        <div
                            key={r.id}
                            className={"vc-qr-ac-item" + (i === sel ? " vc-qr-ac-sel" : "")}
                            onMouseEnter={() => setSel(i)}
                            onMouseDown={e => { e.preventDefault(); pick(r); }}
                        >
                            <span className="vc-qr-ac-dot" style={{ background: c || "transparent" }} />
                            <span className="vc-qr-ac-title">{r.title || r.text.slice(0, 40)}</span>
                            {r.shortcut && <span className="vc-qr-ac-sc">{r.shortcut}</span>}
                            <span className="vc-qr-ac-prev">{r.text.slice(0, 70)}</span>
                        </div>
                    );
                })}
            </div>
            <div className="vc-qr-ac-foot">↑↓ gez · Enter/Tab seç · 📋 düğmesi: bölümler</div>
        </div>
    );
}

// Mesaj yazılan her sohbet türü: normal kanal/DM, yan sohbet, sesli oda sohbeti (guild_room),
// oyun içi katman, yeni alt başlık açma, profilden yanıt. Düzenleme/biyografi vb. kutularda gösterme.
const REPLY_CHAT_TYPES = new Set(["normal", "sidebar", "guild_room", "overlay", "overlay_inline_reply", "thread_creation", "user_profile_reply"]);

const QuickRepliesButton: ChatBarButtonFactory = ({ isAnyChat, type }) => {
    if (!isAnyChat && !REPLY_CHAT_TYPES.has(type?.analyticsName)) return null;
    // Popup'ı sadece ana sohbette çiz (birden fazla kutuda çift açılmasın)
    const withPopup = type?.analyticsName === "normal";
    return (
        <>
            <ChatBarButton
                tooltip="Hazır cevaplar — tıkla: 4 bölümlü pencere · sağ tık: hızlı menü"
                onMouseDown={e => e.preventDefault()}
                onClick={() => openRepliesWindow()}
                onContextMenu={e => ContextMenuApi.openContextMenu(e, () => <RepliesMenu />)}
            >
                <ClipboardIcon />
            </ChatBarButton>
            {withPopup && <QuickReplyPopup />}
        </>
    );
};

export default definePlugin({
    name: "QuickReplies",
    description: "Hazır cevaplar: mesaj kutusundaki 📋 düğmesinden seç ya da kısayol yaz (;kapat). Metinleri ayarlardan düzenle.",
    authors: [{ name: "royroyfx", id: 850759885783826493n }],
    settings,
    managedStyle,
    openReplyModal,

    chatBarButton: {
        icon: ClipboardIcon,
        render: QuickRepliesButton,
    },

    // Önek ";" -> "!" geçişi: eski kısayolları bir kerede güncelle
    start() {
        // eski sayısal bölüm haritasını (sections: id->1|2|3) yeni yerleşim modeline taşı (bir kez)
        const oldSec = settings.store.sections as Record<string, number> | undefined;
        const curPlace = settings.store.place as Record<string, unknown> | undefined;
        if (oldSec && typeof oldSec === "object" && Object.keys(oldSec).length && (!curPlace || !Object.keys(curPlace).length)) {
            const p: Record<string, { s: string; o: number; }> = {};
            const counters: Record<string, number> = {};
            for (const r of (settings.store.replies ?? [])) {
                const n = oldSec[r.id];
                if (n === 1 || n === 2 || n === 3) {
                    const sid = "s" + n;
                    counters[sid] = counters[sid] ?? 0;
                    p[r.id] = { s: sid, o: counters[sid]++ };
                }
            }
            writePlace(p);
        }

        const list = settings.store.replies;
        if (!Array.isArray(list)) return;
        let changed = false;
        const next = list.map((r: Reply) => {
            const sc = String(r.shortcut ?? "");
            if (sc.startsWith(";")) { changed = true; return { ...r, shortcut: "!" + sc.slice(1) }; }
            return r;
        });
        if (changed) saveReplies(next);
    },

    // Kısayol tek başına yazılıp gönderilirse tam metinle değiştir
    onBeforeMessageSend(_, msg) {
        const r = findByShortcut(msg.content);
        if (r) msg.content = r.text;
    },
});
