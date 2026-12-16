"use client";

import { useCallback } from "react";
import { estimateReadingMinutes } from "@/app/content-utils";
import type { Language, Publication } from "./publication";
import { readDemo } from "./writing/demo";
import { useRead } from "./writing/common";
import Blog from "./blog";

export default function LocalBlog({ language, primaryHandle }: {language:Language; primaryHandle:string}) {
  const result = useRead(useCallback(async ():Promise<Publication> => {
    const data=readDemo(language);
    return {
      handle:"linyu",title:language==="zh"?"海边手记":"Coastal diary",sample:true,cover:"coast",
      subtitle:language==="zh"?"风、潮汐与日常生活":"Wind, tides and everyday life",
      posts:data.posts.map((post,index)=>{
        const sourceDoc = data.documents.find(d => d.id === post.source_document_id);
        return {
          slug:post.slug, title:post.title, body:post.snapshot_markdown, tags:sourceDoc?.tags ?? [], date:post.published_at,
          summary:post.summary || post.snapshot_markdown.slice(0,100), minutes:estimateReadingMinutes(post.snapshot_markdown),
          image:"/images/islands/"+["port","notebook","trail","stars"][index%4]+".webp",
        };
      }),
    };
  },[language]));
  if (result.error) return <p role="alert">{result.error}</p>;
  if (!result.data) return null;
  return <Blog initialLanguage={language} primaryHandle={primaryHandle} result={result.data}/>;
}
