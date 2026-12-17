import Blog from "@/features/islands/blog";
import { preferredLanguage } from "@/features/islands/server";
import { goEngineHandle } from "@/db/go-engine";

export default async function BlogNotFound() {
  return <Blog initialLanguage={await preferredLanguage()} result="missing" primaryHandle={goEngineHandle()} />;
}
