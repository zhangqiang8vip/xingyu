import { redirect } from "next/navigation";
import { getAdminIdentity } from "@/server/auth/admin-auth";
import { currentIdentity } from "@/server/auth/identity";
import { getAdminStats, getContentPage, getSiteSettings } from "@/db/queries";
import V2AdminShell from "@/features/v2-admin/V2AdminShell";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const user = await currentIdentity();
  const admin = await getAdminIdentity(user);

  if (!admin && !user) {
    redirect("/login?return_to=%2Fadmin");
  }

  const [settings, aboutPage, stats] = await Promise.all([
    getSiteSettings(),
    getContentPage("about"),
    getAdminStats(),
  ]);

  return (
    <V2AdminShell
      userName={admin?.displayName || user?.displayName || "星屿管理员"}
      siteTitle={settings.brandName}
      siteSubtitle={settings.description}
      aboutContent={aboutPage?.content || ""}
      stats={stats}
    />
  );
}
