import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { estimateReadingMinutes } from "@/app/content-utils";
import { syncBlindedSearchIndex } from "@/features/crypto/client-sync";
import {
  E2EE_SUITE,
  getUnlockedKeySession,
  openE2eeDocument,
  parseE2eeDocument,
  sealE2eeDocument,
  subscribeKeySession,
  type DocumentSecretPayload,
  type UnlockedKeyIdentity,
} from "@/features/crypto/vault";
import { Icon } from "../icons";
import { MinimapOutline } from "../overflow-kit";
import { request, studioUrl } from "../studio-kit";
import { Kbd, SelectMenu, TagPillsInput } from "../ui-kit";
import { useRegisterAskContext } from "../global-ask/context-bus";
import { useRegisterEditorBridge } from "../global-ask/editor-bridge";
import type { Writer } from "./api";
import { EDITOR_BLOCKS, extractOutline, type EditorBlockCategory, type EditorBlockItem } from "./blocks-catalog";
import { Modal, Pending, useRead, useTask } from "./common";
import type { Draft, Space } from "./demo";
import { PublishDialog } from "./publish";
import { HistoryDialog, ReviewDialog } from "./review";
import { KeyUnlockBox, loadKnownRecipients, VaultSealDialog } from "./vault-dialog";
import type { VditorSurfaceHandle } from "./vditor-surface";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));
const VditorSurface = lazy(() => import("./vditor-surface"));

export function Editor({ api, docId, spaceId }: { api: Writer; docId: string; spaceId: string }) {
  const { t, get, spaces: getSpaces } = api;
  const state = useRead(useCallback(async () => {
    const [spaces, draft] = await Promise.all([getSpaces(), docId ? get(docId) : undefined]);
    return { spaces, draft };
  }, [getSpaces, get, docId]));
  if (!state.data) return <Pending state={state} t={t} />;
  if (!state.data.spaces.length && !state.data.draft) {
    return <p className="wr-empty">{t("请联系管理员分配空间后开始写作。", "Ask your administrator for a space before writing.")}</p>;
  }
  return <Workspace api={api} spaceId={spaceId} {...state.data} />;
}

function BlockPalettePopover({
  anchor,
  host,
  t,
  lang,
  onPick,
  onClose,
}: {
  anchor: { top: number; left: number };
  host: HTMLElement;
  t: Writer["t"];
  lang: "zh" | "en";
  onPick: (block: EditorBlockItem) => void;
  onClose: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<"all" | EditorBlockCategory>("all");
  const [activeIdx, setActiveIdx] = useState(0);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return EDITOR_BLOCKS.filter(item => {
      if (cat !== "all" && item.category !== cat) return false;
      if (!needle) return true;
      return [item.id, ...item.aliases, item.zhTitle, item.enTitle, item.zhDesc, item.enDesc]
        .some(field => field.toLowerCase().includes(needle));
    });
  }, [query, cat]);

  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
    function onPointer(event: PointerEvent) {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) onClose();
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [onClose]);

  const categories: readonly [typeof cat, string][] = [
    ["all", t("全部", "All")],
    ["typography", t("基础排版", "Basic")],
    ["advanced", t("专业内容", "Rich")],
    ["xingyu", t("星屿组件", "Interactive")],
  ];

  const safeIdx = filtered.length ? Math.min(activeIdx, filtered.length - 1) : 0;

  return createPortal(
    <div
      ref={boxRef}
      role="dialog"
      aria-label={t("插入内容块", "Insert content block")}
      className="wr-block-popover"
      style={{
        top: Math.max(12, Math.min(anchor.top, window.innerHeight - 430)),
        left: Math.max(12, Math.min(anchor.left, window.innerWidth - 356)),
      }}
      onKeyDown={e => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        } else if (e.key === "ArrowDown" && filtered.length) {
          e.preventDefault();
          const next = (safeIdx + 1) % filtered.length;
          setActiveIdx(next);
          requestAnimationFrame(() => {
            boxRef.current?.querySelector<HTMLElement>(`[data-blk-idx="${next}"]`)?.scrollIntoView({ block: "nearest" });
          });
        } else if (e.key === "ArrowUp" && filtered.length) {
          e.preventDefault();
          const next = (safeIdx - 1 + filtered.length) % filtered.length;
          setActiveIdx(next);
          requestAnimationFrame(() => {
            boxRef.current?.querySelector<HTMLElement>(`[data-blk-idx="${next}"]`)?.scrollIntoView({ block: "nearest" });
          });
        } else if (e.key === "Enter" && filtered[safeIdx]) {
          e.preventDefault();
          onPick(filtered[safeIdx]!);
        }
      }}
    >
      <div className="wr-block-search">
        <Icon name="search" size={15} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder={t("搜索标题、表格、流程图、指标卡…", "Filter blocks (table, diagram, callout…)")}
          aria-label={t("搜索内容块", "Filter blocks")}
          onChange={e => {
            setQuery(e.target.value);
            setActiveIdx(0);
          }}
        />
        <Kbd>Esc</Kbd>
      </div>
      <div className="wr-block-cats" role="tablist">
        {categories.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={cat === id}
            onClick={() => {
              setCat(id);
              setActiveIdx(0);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="wr-block-list" role="listbox">
        {filtered.length === 0 && (
          <p className="wr-block-empty">{t("没有匹配的区块模板", "No matching blocks")}</p>
        )}
        {filtered.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            role="option"
            data-blk-idx={idx}
            aria-selected={idx === safeIdx}
            className="wr-block-item"
            onMouseEnter={() => setActiveIdx(idx)}
            onClick={() => onPick(item)}
          >
            <span className="wr-block-glyph" data-cat={item.category}>{item.glyph}</span>
            <span className="wr-block-copy">
              <strong>{lang === "zh" ? item.zhTitle : item.enTitle}</strong>
              <small>{lang === "zh" ? item.zhDesc : item.enDesc}</small>
            </span>
            <code className="wr-block-slash">/{item.aliases[0]}</code>
          </button>
        ))}
      </div>
    </div>,
    host,
  );
}

type PlainBaseline = {
  title: string;
  summary: string;
  tags: string[];
  text: string;
  isE2EE: boolean;
  maskTitle: string;
};

function resolveInitialDraft(draft?: Draft): {
  unlocked: boolean;
  unlockError: string;
  baseline: PlainBaseline;
} {
  if (!draft) {
    return {
      unlocked: true,
      unlockError: "",
      baseline: { title: "", summary: "", tags: [], text: "", isE2EE: false, maskTitle: "" },
    };
  }
  if (!draft.e2ee_enabled) {
    return {
      unlocked: true,
      unlockError: "",
      baseline: {
        title: draft.title,
        summary: draft.summary ?? "",
        tags: draft.tags ?? [],
        text: draft.content_markdown ?? "",
        isE2EE: false,
        maskTitle: "",
      },
    };
  }
  const env = parseE2eeDocument(draft.content_markdown);
  if (!env) {
    return {
      unlocked: true,
      unlockError: "",
      baseline: {
        title: draft.title,
        summary: draft.summary ?? "",
        tags: draft.tags ?? [],
        text: draft.content_markdown ?? "",
        isE2EE: true,
        maskTitle: draft.title,
      },
    };
  }
  const ks = getUnlockedKeySession();
  if (!ks) {
    return {
      unlocked: false,
      unlockError: "",
      baseline: { title: draft.title, summary: "", tags: [], text: "", isE2EE: true, maskTitle: env.mask_title },
    };
  }
  try {
    const opened = openE2eeDocument(env, ks.privateHex);
    return {
      unlocked: true,
      unlockError: "",
      baseline: {
        title: opened.title,
        summary: opened.summary ?? "",
        tags: opened.tags ?? [],
        text: opened.content_markdown ?? "",
        isE2EE: true,
        maskTitle: env.mask_title,
      },
    };
  } catch (err) {
    return {
      unlocked: false,
      unlockError: err instanceof Error ? err.message : String(err),
      baseline: { title: draft.title, summary: "", tags: [], text: "", isE2EE: true, maskTitle: env.mask_title },
    };
  }
}

function Workspace({ api, spaces, draft, spaceId }: { api: Writer; spaces: Space[]; draft?: Draft; spaceId: string }) {
  const { t, demo } = api;
  const initialState = useMemo(() => resolveInitialDraft(draft), [draft]);
  const [saved, setSaved] = useState(draft);
  const [baseline, setBaseline] = useState<PlainBaseline>(initialState.baseline);
  const [sealedUnlocked, setSealedUnlocked] = useState(initialState.unlocked);
  const [unlockErr, setUnlockErr] = useState(initialState.unlockError);
  const [isE2EE, setIsE2EE] = useState(initialState.baseline.isE2EE);
  const [maskTitle, setMaskTitle] = useState(initialState.baseline.maskTitle);
  const [title, setTitle] = useState(initialState.baseline.title);
  const [text, setText] = useState(initialState.baseline.text);
  const [summary, setSummary] = useState(initialState.baseline.summary);
  const [tagList, setTagList] = useState<string[]>(() => initialState.baseline.tags);
  const [keySession, setKeySession] = useState<UnlockedKeyIdentity | null>(() => getUnlockedKeySession());
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [unlockModalMode, setUnlockModalMode] = useState<"enable-e2ee" | "save-e2ee" | null>(null);
  const [selected, setSelected] = useState(draft?.space_id ?? (spaces.some(s => s.id === spaceId) ? spaceId : spaces[0]?.id ?? ""));
  const [mode, setMode] = useState<"write" | "split" | "preview">("write");
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [paletteState, setPaletteState] = useState<{ anchor: { top: number; left: number }; host: HTMLElement } | null>(null);
  const [dialog, setDialog] = useState<"history" | "review" | "publish">();
  const [rtSession, setRtSession] = useState("");
  const [notice, setNotice] = useState("");

  const task = useTask(t);
  const surfaceRef = useRef<VditorSurfaceHandle>(null);
  const previewPaneRef = useRef<HTMLElement>(null);
  const insertBtnRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLInputElement>(null);

  const metaEditable = !saved || demo || isE2EE;
  const dirty = sealedUnlocked && (
    isE2EE !== baseline.isE2EE ||
    (isE2EE && maskTitle !== baseline.maskTitle) ||
    title !== baseline.title ||
    text !== baseline.text ||
    (metaEditable && (summary !== baseline.summary || tagList.join("\u0000") !== baseline.tags.join("\u0000")))
  );

  const preview = useDeferredValue(text);
  const headings = useMemo(() => extractOutline(preview), [preview]);
  const charCount = useMemo(() => Array.from(text.replace(/\s/g, "")).length, [text]);
  const paraCount = useMemo(
    () => (text.trim() ? text.trim().split(/\n\s*\n/).filter(Boolean).length : 0),
    [text],
  );
  const activeSpaceName = useMemo(
    () => spaces.find(s => s.id === selected)?.name ?? "",
    [selected, spaces],
  );

  function applyUnlockedIdentity(id: UnlockedKeyIdentity | null) {
    setKeySession(id);
    if (!id || sealedUnlocked || !saved?.e2ee_enabled) return;
    const env = parseE2eeDocument(saved.content_markdown);
    if (!env) return;
    try {
      const opened = openE2eeDocument(env, id.privateHex);
      const nextBase: PlainBaseline = {
        title: opened.title,
        summary: opened.summary ?? "",
        tags: opened.tags ?? [],
        text: opened.content_markdown ?? "",
        isE2EE: true,
        maskTitle: env.mask_title,
      };
      setBaseline(nextBase);
      setTitle(nextBase.title);
      setSummary(nextBase.summary);
      setTagList(nextBase.tags);
      setText(nextBase.text);
      setMaskTitle(nextBase.maskTitle);
      setSealedUnlocked(true);
      setUnlockErr("");
      surfaceRef.current?.setMarkdown(nextBase.text);
    } catch (err) {
      setUnlockErr(err instanceof Error ? err.message : String(err));
    }
  }

  const onSessionChange = useEffectEvent(() => applyUnlockedIdentity(getUnlockedKeySession()));

  useEffect(() => {
    return subscribeKeySession(() => onSessionChange());
  }, []);

  useRegisterAskContext(20, {
    surface: "studio",
    kind: "editor_draft",
    lang: api.lang,
    demo,
    documentId: saved?.id,
    spaceId: selected,
    spaceName: activeSpaceName,
    title: sealedUnlocked ? (title.trim() || t("未命名草稿", "Untitled draft")) : t("🔒 待解锁私密文章", "🔒 Locked private doc"),
    content: sealedUnlocked ? (summary.trim() ? `${summary.trim()}\n\n${text}` : text) : "",
    bottomOffset: 52,
  });

  const liveEditorStateRef = useRef({ saved, selected, title, summary, tagList, text, dirty });
  useEffect(() => {
    liveEditorStateRef.current = { saved, selected, title, summary, tagList, text, dirty };
  }, [saved, selected, title, summary, tagList, text, dirty]);

  const editorBridgeCtrl = useMemo(
    () => ({
      getSnapshot: () => {
        const cur = liveEditorStateRef.current;
        return {
          documentId: cur.saved?.id,
          spaceId: cur.selected,
          title: cur.title,
          summary: cur.summary,
          tags: [...cur.tagList],
          markdown: cur.text,
          dirty: cur.dirty,
        };
      },
      setDocumentFields: (patch: { title?: string; summary?: string; tags?: string[]; markdown?: string }) => {
        if (patch.title !== undefined) setTitle(patch.title);
        if (patch.summary !== undefined) setSummary(patch.summary);
        if (patch.tags !== undefined) setTagList(patch.tags);
        if (patch.markdown !== undefined) {
          setText(patch.markdown);
          surfaceRef.current?.setMarkdown(patch.markdown);
        }
        setNotice(t("已应用 AI 编辑", "Applied AI edit"));
      },
      insertBlockAtCursor: (snippet: string) => {
        surfaceRef.current?.insertBlock(snippet);
      },
      saveNow: () => save(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );
  useRegisterEditorBridge(editorBridgeCtrl);

  async function toggleRealtime() {
    if (!saved) return;
    await task.run(async () => {
      if (!rtSession) {
        if (demo) {
          setRtSession("rt-" + saved.id.slice(0, 6));
          setNotice(t("实时协同会话已开启", "Realtime collaboration active"));
        } else {
          const res = await request<{ id: string }>("/api/v1/realtime/sessions", {
            method: "POST",
            body: JSON.stringify({ document_id: saved.id }),
          });
          setRtSession(res.id);
          setNotice(t("实时协同会话已开启", "Realtime collaboration active"));
        }
      } else {
        if (!demo) {
          await request("/api/v1/realtime/sessions/" + encodeURIComponent(rtSession) + "/flush", {
            method: "POST",
            body: JSON.stringify({ content_markdown: text }),
          });
        }
        setRtSession("");
        setNotice(t("协同会话已落盘为新版本", "Realtime session flushed to version"));
      }
    });
  }

  function accept(doc: Draft, explicitBaseline?: PlainBaseline) {
    setSaved(doc);
    if (explicitBaseline) {
      setBaseline(explicitBaseline);
      setTitle(explicitBaseline.title);
      setText(explicitBaseline.text);
      setSummary(explicitBaseline.summary);
      setTagList(explicitBaseline.tags);
      setIsE2EE(explicitBaseline.isE2EE);
      setMaskTitle(explicitBaseline.maskTitle);
      setSealedUnlocked(true);
    } else {
      const next = resolveInitialDraft(doc);
      setBaseline(next.baseline);
      setSealedUnlocked(next.unlocked);
      setUnlockErr(next.unlockError);
      setIsE2EE(next.baseline.isE2EE);
      setMaskTitle(next.baseline.maskTitle);
      setTitle(next.baseline.title);
      setText(next.baseline.text);
      setSummary(next.baseline.summary);
      setTagList(next.baseline.tags);
      surfaceRef.current?.setMarkdown(next.baseline.text);
    }
    setDialog(undefined);
    task.clear();
    setNotice((doc.e2ee_enabled ? "🔐 " : "") + t("已保存", "Saved") + " · v" + doc.head_version);
    if (!saved) history.replaceState(history.state, "", studioUrl("editor", demo, { doc: doc.id, space: doc.space_id }));
  }

  function performSaveWithKey(activeKey: UnlockedKeyIdentity | null, after?: "publish") {
    if (!sealedUnlocked) return;
    if (!title.trim()) {
      setNotice(t("请先填写文章标题。", "Add a title first."));
      headingRef.current?.focus();
      return;
    }
    if (after === "publish" && isE2EE) {
      setNotice(t("私密加密文章禁止公开发布。如需公开文章并只加密其中几段凭据，请切换为公开文档并嵌入“国密密码组件”。", "Encrypted documents cannot be published publicly. Switch to normal mode and embed Vault cards instead."));
      return;
    }
    if (saved && !dirty) {
      if (after) setDialog(after);
      return;
    }
    if (isE2EE && !activeKey) {
      setUnlockModalMode("save-e2ee");
      return;
    }
    setNotice("");
    void task.run(async () => {
      if (isE2EE && activeKey) {
        const recipients = loadKnownRecipients(activeKey);
        const payload: DocumentSecretPayload = {
          title: title.trim(),
          summary: summary.trim(),
          tags: tagList,
          content_markdown: text,
        };
        const env = sealE2eeDocument(payload, recipients, maskTitle.trim() || undefined);
        const next = await api.save({
          title: env.mask_title,
          space_id: selected,
          content_markdown: JSON.stringify(env),
          summary: "",
          tags: [],
          e2ee_enabled: true,
          e2ee_kid: env.kid,
          e2ee_alg: E2EE_SUITE,
        }, saved);
        accept(next, {
          title: payload.title,
          summary: payload.summary,
          tags: payload.tags,
          text: payload.content_markdown,
          isE2EE: true,
          maskTitle: env.mask_title,
        });
        if (!demo) {
          const syncedCount = await syncBlindedSearchIndex(next.id, payload, activeKey, recipients).catch(() => -1);
          if (syncedCount >= 0) {
            setNotice(t(`🔐 密文与 ${syncedCount} 个盲化检索向量分片已同步`, `🔐 Encrypted & synced ${syncedCount} blinded search chunks`));
          } else {
            setNotice(t("🔐 密文已保存（盲化向量索引同步稍后重试）", "🔐 Saved ciphertext (blind search sync skipped)"));
          }
        }
        return;
      }

      const next = await api.save({
        title: title.trim(),
        space_id: selected,
        content_markdown: text,
        summary: summary.trim(),
        tags: tagList,
        ...(saved?.e2ee_enabled ? { e2ee_enabled: false, e2ee_kid: "", e2ee_alg: "" } : {}),
      }, saved);
      accept(next, {
        title: next.title,
        summary: next.summary ?? "",
        tags: next.tags ?? [],
        text: next.content_markdown,
        isE2EE: false,
        maskTitle: "",
      });
      if (after) setDialog(after);
    });
  }

  function save(after?: "publish") {
    performSaveWithKey(getUnlockedKeySession(), after);
  }

  function toggleE2eeMode() {
    if (!sealedUnlocked) return;
    if (!isE2EE) {
      if (!keySession) {
        setUnlockModalMode("enable-e2ee");
        return;
      }
      setIsE2EE(true);
      setNotice(t("已切换为国密零知识私密模式（点击保存生效）", "Switched to SM2+SM4 private mode (save to encrypt)"));
    } else {
      if (saved?.e2ee_enabled && !window.confirm(t("切换为公开明文模式后，下次保存将把明文写入服务器。确定继续吗？", "Switching to plaintext mode will send plaintext to server on next save. Continue?"))) {
        return;
      }
      setIsE2EE(false);
      setNotice(t("已切换为普通可公开文档模式（点击保存生效）", "Switched to standard mode (save to apply)"));
    }
  }

  function handlePurgeHistory() {
    if (!saved?.e2ee_enabled) return;
    if (!window.confirm(t("确定清空此私密文档的所有旧版本历史记录与遗留明文分片吗？此操作不可撤销。", "Purge all historical document_versions and plaintext chunks for this doc?"))) {
      return;
    }
    void task.run(async () => {
      const removed = await api.purgePlaintext(saved.id);
      setNotice(t(`已销毁 ${removed} 条历史版本及遗留明文分片`, `Purged ${removed} historical snapshots`));
    });
  }

  function openBlockPalette() {
    if (paletteState) {
      setPaletteState(null);
      return;
    }
    const rect = insertBtnRef.current?.getBoundingClientRect();
    const host = insertBtnRef.current?.closest<HTMLElement>(".is-shell") ?? document.body;
    setPaletteState({
      anchor: rect ? { top: rect.bottom + 8, left: rect.left } : { top: 160, left: 280 },
      host,
    });
  }

  function insertRawSnippet(snippet: string) {
    if (mode === "preview") {
      setMode("write");
      const sep = text && !text.endsWith("\n") ? "\n\n" : "";
      setText(text + sep + snippet.trim() + "\n");
      return;
    }
    surfaceRef.current?.insertBlock(snippet);
  }

  function insertChosenBlock(block: EditorBlockItem) {
    setPaletteState(null);
    if (block.id === "vault") {
      setVaultModalOpen(true);
      return;
    }
    insertRawSnippet(block.snippet);
  }

  function jumpToOutline(headingText: string, index: number) {
    if (mode !== "write" && previewPaneRef.current) {
      const nodes = Array.from(previewPaneRef.current.querySelectorAll<HTMLElement>("h1, h2, h3"));
      const target = nodes[index] ?? nodes.find(n => n.textContent?.trim() === headingText);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
    }
    surfaceRef.current?.scrollToHeading(headingText, index);
  }

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey)) return;
    const lower = event.key.toLowerCase();
    if (lower === "s") {
      event.preventDefault();
      if (!dialog && !task.busy) save();
    } else if (event.key === "/") {
      event.preventDefault();
      openBlockPalette();
    }
  });

  useEffect(() => {
    document.addEventListener("keydown", onShortcut);
    return () => document.removeEventListener("keydown", onShortcut);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty]);

  const spaceOptions = useMemo(() => {
    const items = spaces.map(s => ({
      value: s.id,
      label: s.name,
      description: s.description || undefined,
      icon: "layers" as const,
    }));
    if (saved && !spaces.some(s => s.id === selected)) {
      items.push({ value: selected, label: t("当前空间", "Current space"), description: undefined, icon: "layers" as const });
    }
    return items;
  }, [spaces, saved, selected, t]);

  const modes = {
    write: t("即时创作", "Instant"),
    split: t("源码分屏", "Split"),
    preview: t("成稿预览", "Preview"),
  };

  return <div className="wr-work">
    <div className="wr-between wr-wrap wr-top">
      <div className="wr-actions">
        <a
          className="is-icon wr-back"
          href={studioUrl("library", demo, { space: selected })}
          data-route-transition="none"
          aria-label={t("返回文档列表", "Back to library")}
        >
          <Icon name="arrow" />
        </a>
        <SelectMenu
          ariaLabel={t("所属空间", "Space")}
          disabled={!!saved || task.busy}
          value={selected}
          options={spaceOptions}
          onChange={setSelected}
        />
        <span
          className={
            "wr-status-pill" +
            (rtSession ? " is-live" : dirty ? " is-dirty" : saved ? " is-saved" : "")
          }
          role="status"
        >
          <i aria-hidden="true" />
          {rtSession
            ? t("实时协同中", "Live sync")
            : dirty
              ? t("未保存更改", "Unsaved edits")
              : saved
                ? `${t("已同步", "Synced")} · v${saved.head_version}`
                : t("新文档草稿", "New draft")}
        </span>
      </div>
      <div className="wr-actions">
        <button
          type="button"
          className={isE2EE ? "st-btn st-primary" : "st-btn"}
          aria-pressed={isE2EE}
          disabled={task.busy || !sealedUnlocked}
          onClick={toggleE2eeMode}
          title={t("开启后仅在客户端以国密 SM2+SM4 加密保存，服务端零明文", "Toggle zero-knowledge SM2+SM4 encryption")}
        >
          {isE2EE ? "🔐 " + t("私密加密", "Private E2EE") : "🌐 " + t("公开可编", "Standard")}
        </button>
        {saved?.e2ee_enabled && sealedUnlocked && (
          <button
            type="button"
            className="st-btn"
            disabled={task.busy}
            onClick={handlePurgeHistory}
            title={t("销毁曾以明文保存的历史版本快照（防拖库）", "Purge old plaintext snapshots")}
          >
            {t("销毁明文历史", "Purge History")}
          </button>
        )}
        <button
          type="button"
          className="st-btn wr-outline-toggle"
          aria-pressed={outlineOpen}
          onClick={() => setOutlineOpen(v => !v)}
          title={t("显示或收起章节大纲", "Toggle document outline")}
        >
          <Icon name="list" size={15} />
          {t("大纲", "Outline")}
          {headings.length > 0 && <span className="wr-count-pill">{headings.length}</span>}
        </button>
        {saved && !isE2EE && (
          <button
            className="st-btn"
            type="button"
            disabled={task.busy}
            onClick={() => void toggleRealtime()}
            title={t("开启或落盘实时协作会话", "Start or flush realtime collaboration session")}
          >
            <Icon name="users" size={16} />
            {rtSession ? t("落盘协同", "Flush live") : t("实时协同", "Co-edit")}
          </button>
        )}
        {saved && (
          <button
            className="is-icon"
            title={t("版本历史", "Version history")}
            aria-label={t("版本历史", "Version history")}
            disabled={dirty || task.busy}
            onClick={() => setDialog("history")}
          >
            <Icon name="clock" />
          </button>
        )}
        {saved && (
          <button
            className="is-icon"
            title={t("审阅链接", "Review links")}
            aria-label={t("审阅链接", "Review links")}
            disabled={dirty || task.busy}
            onClick={() => setDialog("review")}
          >
            <Icon name="link" />
          </button>
        )}
        <button className="st-btn" disabled={task.busy || !sealedUnlocked || (!!saved && !dirty)} onClick={() => save()}>
          {task.busy ? t("保存中…", "Saving…") : isE2EE ? t("加密保存", "Encrypt & Save") : t("保存", "Save")}
        </button>
        {!isE2EE && (
          <button className="st-btn st-primary" disabled={task.busy || !sealedUnlocked} onClick={() => save("publish")}>
            {t("发布", "Publish")}
            <Icon name="arrow" size={16} />
          </button>
        )}
      </div>
    </div>

    {task.error && <p className="wr-alert" role="alert">{task.error}</p>}

    {!sealedUnlocked && saved ? (
      <div className="wr-paper" style={{ padding: 28, maxWidth: 560, margin: "24px auto" }}>
        <div style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className="wr-ver-pill">🔐 SM2 + SM4-CTR-SM3</span>
            <strong>{saved.title}</strong>
          </div>
          {unlockErr && <p className="wr-alert" role="alert">{unlockErr}</p>}
          <KeyUnlockBox
            demo={demo}
            t={t}
            title={t("此文章受端到端加密保护", "End-to-End Encrypted Document")}
            subtitle={t("请输入保护口令解开本机 SM2 私钥，或导入对应的密钥备份后查看和编辑原文。", "Unlock your local SM2 private key or import your backup to decrypt this article.")}
            onUnlocked={id => applyUnlockedIdentity(id)}
          />
        </div>
      </div>
    ) : (
    <div className="wr-paper">
      <div className="wr-between wr-wrap wr-toolbar">
        <div className="wr-ribbon-left">
          <button
            ref={insertBtnRef}
            type="button"
            className="wr-insert-btn"
            aria-expanded={paletteState !== null}
            aria-haspopup="dialog"
            disabled={task.busy}
            onClick={openBlockPalette}
          >
            <Icon name="plus" size={15} />
            <span>{t("插入内容块", "Insert block")}</span>
            <Kbd>/</Kbd>
          </button>
          <span className="wr-slash-tip">
            {t("正文中键入 / 随时唤起命令菜单 · 支持粘贴或拖拽上传图片", "Type / anywhere for commands · Paste or drop images")}
          </span>
        </div>
        <div className="wr-modes" role="group" aria-label={t("视图模式", "Editor view mode")}>
          {(["write", "split", "preview"] as const).map(key => (
            <button type="button" key={key} aria-pressed={mode === key} onClick={() => setMode(key)}>
              {modes[key]}
            </button>
          ))}
        </div>
      </div>

      <div className="wr-stage" data-mode={mode} data-outline={outlineOpen ? "open" : "closed"}>
        <div className="wr-main-col">
          <div className="wr-doc-head">
            <input
              ref={headingRef}
              className="wr-doctitle"
              value={title}
              disabled={task.busy}
              placeholder={t("输入文章标题…", "Untitled document…")}
              aria-label={t("文章标题", "Document title")}
              onChange={e => setTitle(e.target.value)}
            />
            <div className="wr-meta-bar">
              {(metaEditable || summary) && (
                <div className="wr-summary-line">
                  <span className="wr-meta-label">{t("导语", "Lead")}</span>
                  {metaEditable ? (
                    <input
                      type="text"
                      className="wr-summary-input"
                      value={summary}
                      disabled={task.busy}
                      aria-label={t("文章摘要", "Document summary")}
                      placeholder={t("补充一句话摘要，用于列表与站点卡片展示（选填）…", "Add a one-line summary for cards and feeds (optional)…")}
                      onChange={e => setSummary(e.target.value)}
                    />
                  ) : (
                    <p className="wr-summary-static">{summary}</p>
                  )}
                </div>
              )}
              {(metaEditable || tagList.length > 0) && (
                <div className="wr-tags-line">
                  <span className="wr-meta-label">{t("标签", "Tags")}</span>
                  <TagPillsInput
                    tags={tagList}
                    onChange={setTagList}
                    disabled={!metaEditable || task.busy}
                    ariaLabel={t("文章标签", "Document tags")}
                    placeholder={t("输入标签后按回车确认…", "Type a tag and press Enter…")}
                  />
                </div>
              )}
              {isE2EE && (
                <div className="wr-summary-line">
                  <span className="wr-meta-label" style={{ whiteSpace: "nowrap" }}>{t("脱敏标题", "Server mask")}</span>
                  <input
                    type="text"
                    className="wr-summary-input"
                    value={maskTitle}
                    disabled={task.busy}
                    aria-label={t("服务器对外占位标题", "Server masked title")}
                    placeholder={t("可选：数据库仅见此伪装名，留空自动生成 🔒 私密文档 · 指纹…", "Optional placeholder stored in DB (auto-masked if blank)…")}
                    onChange={e => setMaskTitle(e.target.value)}
                  />
                </div>
              )}
            </div>
          </div>

          <div className="wr-pages" data-mode={mode}>
            {mode !== "preview" && (
              <Suspense fallback={<div className="wr-editor-loading">{t("正在初始化创作画布…", "Initializing writing studio…")}</div>}>
                <VditorSurface
                  ref={surfaceRef}
                  initialValue={text}
                  editorMode={mode === "split" ? "sv" : "ir"}
                  lang={api.lang}
                  demo={demo}
                  disabled={task.busy}
                  placeholder={t(
                    "从第一句话开始创作…\n键入 / 插入标题、待办清单、数据表格、Mermaid 流程图或星屿交互组件",
                    "Begin writing…\nType / to insert headings, checklists, tables, Mermaid diagrams, or interactive blocks",
                  )}
                  onChange={setText}
                  onUploadError={msg => setNotice(msg)}
                />
              </Suspense>
            )}
            {mode !== "write" && (
              <article ref={previewPaneRef} className="wr-preview-pane markdown-body">
                {preview ? (
                  <Suspense fallback="…"><Markdown>{preview}</Markdown></Suspense>
                ) : (
                  <p className="wr-preview-empty">
                    {t("在编辑器中撰写内容或插入区块后，这里会实时呈现最终发布排版。", "Start writing or insert a block to preview the published layout.")}
                  </p>
                )}
              </article>
            )}
          </div>
        </div>

        {outlineOpen && (
          headings.length === 0 ? (
            <aside className="wr-outline" aria-label={t("章节大纲", "Document outline")}>
              <div className="wr-outline-head">
                <strong>{t("章节大纲", "Outline")}</strong>
                <span>H1–H3</span>
              </div>
              <div className="wr-outline-empty">
                <p>{t("使用 # 标题语法或插入块菜单建立文章结构，大纲将在此实时同步。", "Add # headings or use /h2 to structure your article and navigate sections.")}</p>
                {mode !== "preview" && (
                  <button
                    type="button"
                    className="st-btn"
                    onClick={() => insertChosenBlock(EDITOR_BLOCKS[1]!)}
                  >
                    <Icon name="plus" size={14} />{t("插入二级标题", "Add H2 heading")}
                  </button>
                )}
              </div>
            </aside>
          ) : (
            <MinimapOutline
              headings={headings}
              articleRef={previewPaneRef}
              onJump={jumpToOutline}
              defaultPinned={headings.length <= 24}
              lang={api.lang}
              ariaLabel={t("章节大纲", "Document outline")}
            />
          )
        )}
      </div>

      <div className="wr-between wr-foot wr-wrap">
        <div className="wr-foot-stats">
          <span><strong>{charCount.toLocaleString()}</strong> {t("字", "chars")}</span>
          <i>·</i>
          <span><strong>{paraCount}</strong> {t("段", "paragraphs")}</span>
          <i>·</i>
          <span>{t("预计", "Est.")} <strong>{estimateReadingMinutes(text)}</strong> {t("分钟阅读", "min read")}</span>
          {notice && <><i>·</i><span className="wr-foot-notice" role="status">{notice}</span></>}
        </div>
        <div className="wr-foot-hints" aria-hidden="true">
          <span><Kbd>/</Kbd> {t("斜杠块", "Slash menu")}</span>
          <span><Kbd>Ctrl</Kbd><Kbd>/</Kbd> {t("组件面板", "Block picker")}</span>
          <span><Kbd>Ctrl</Kbd><Kbd>B</Kbd> {t("加粗", "Bold")}</span>
          <span><Kbd>Ctrl</Kbd><Kbd>S</Kbd> {t("保存", "Save")}</span>
        </div>
      </div>
    </div>
    )}

    {vaultModalOpen && (
      <VaultSealDialog
        demo={demo}
        t={t}
        onInsert={snippet => {
          setVaultModalOpen(false);
          insertRawSnippet(snippet);
        }}
        onClose={() => setVaultModalOpen(false)}
      />
    )}
    {unlockModalMode && (
      <Modal
        title={t("需要 SM2 私钥保护此私密文章", "SM2 Private Key Required")}
        t={t}
        busy={task.busy}
        close={() => setUnlockModalMode(null)}
      >
        <KeyUnlockBox
          demo={demo}
          t={t}
          onUnlocked={id => {
            setKeySession(id);
            const nextMode = unlockModalMode;
            setUnlockModalMode(null);
            setIsE2EE(true);
            if (nextMode === "save-e2ee") {
              performSaveWithKey(id);
            }
          }}
          onCancel={() => setUnlockModalMode(null)}
        />
      </Modal>
    )}
    {paletteState && (
      <BlockPalettePopover
        anchor={paletteState.anchor}
        host={paletteState.host}
        t={t}
        lang={api.lang}
        onPick={insertChosenBlock}
        onClose={() => setPaletteState(null)}
      />
    )}
    {saved && dialog === "publish" && <PublishDialog api={api} doc={saved} close={() => setDialog(undefined)} />}
    {saved && dialog === "review" && <ReviewDialog api={api} doc={saved} close={() => setDialog(undefined)} />}
    {saved && dialog === "history" && <HistoryDialog api={api} doc={saved} close={() => setDialog(undefined)} accept={accept} />}
  </div>;
}
