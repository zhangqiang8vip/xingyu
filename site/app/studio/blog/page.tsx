import { preferredLanguage } from "@/features/islands/server";
import { goEngineHandle } from "@/db/go-engine";
import LocalBlog from "@/features/islands/local-blog";

export const dynamic = "force-dynamic";
export const metadata = { title: "博客体验", robots:{index:false,follow:false} };

export default async function SamplePublication() {
  return <LocalBlog language={await preferredLanguage()} primaryHandle={goEngineHandle()}/>;
}
