"use client";

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { StudioProps } from "../studio-kit";
import { writingApi } from "./api";
import { Editor } from "./editor";
import { Library } from "./library";
import { Publishing } from "./publish";
import "./writing.css";

export default function Writing({ locale, demo, view }: StudioProps) {
  const nextParams = useSearchParams();
  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : nextParams;
  // 切换语言仅更换界面文案，不重载未保存的编辑器或将已有示例草稿翻译掉。
  const [initialLanguage] = useState(locale.lang);
  const data = useMemo(() => writingApi(demo, initialLanguage), [demo, initialLanguage]);
  const api = { ...data, t: locale.t, lang: locale.lang };
  const spaceId = params.get("space") ?? "";
  return <div className="wr-root">
    {view === "editor" ? <Editor api={api} docId={params.get("doc") ?? ""} spaceId={spaceId}/> :
     view === "publish" ? <Publishing api={api} siteId={params.get("site") ?? ""}/> :
     <Library api={api} spaceId={spaceId}/>}
  </div>;
}
