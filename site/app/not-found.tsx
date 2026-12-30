import StatusPage from "@/features/islands/status-page";
import { preferredLanguage } from "@/features/islands/server";

export default async function NotFound() {
  return <StatusPage code={404} language={await preferredLanguage()} />;
}
