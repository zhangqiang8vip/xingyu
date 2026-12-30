import { preferredLanguage } from "@/features/islands/server";
import Preview from "@/features/islands/preview";

export const dynamic = "force-dynamic";
export const metadata = { title:"审阅", robots:{index:false,follow:false}, referrer:"no-referrer" };

export default async function ReviewPage() {
  return <Preview language={await preferredLanguage()}/>;
}
