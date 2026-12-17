import { redirect } from "next/navigation";
import type { PageSearchParams } from "@/app/content-utils";

export const dynamic = "force-dynamic";

export default async function LoginRedirectPage({ searchParams }: { searchParams: PageSearchParams }) {
  const query = await searchParams;
  const next = new URLSearchParams();
  const mode = typeof query.mode === "string" && ["login", "register", "forgot-password", "reset-password"].includes(query.mode)
    ? query.mode
    : "login";
  next.set("mode", mode);
  const returnTo = typeof query.return_to === "string" ? query.return_to : "";
  if (returnTo.startsWith("/") && !returnTo.startsWith("//")) {
    next.set("return_to", returnTo);
  }
  redirect(`/studio?${next.toString()}`);
}
