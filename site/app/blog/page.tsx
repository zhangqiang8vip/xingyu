import { redirect } from "next/navigation";
import { goEngineHandle } from "@/db/go-engine";

export const dynamic = "force-dynamic";

export default function BlogIndex() {
  redirect("/blog/" + encodeURIComponent(goEngineHandle()));
}
