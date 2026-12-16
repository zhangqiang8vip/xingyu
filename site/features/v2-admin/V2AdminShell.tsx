"use client";

import React, { useState } from "react";
import SiteNavigation from "@/features/navigation/SiteNavigation";
import { SpacesConsole } from "./SpacesConsole";
import { GovernanceConsole } from "./GovernanceConsole";
import "./v2-admin.css";

export default function V2AdminShell({
  userName,
  siteTitle,
  siteSubtitle,
  aboutContent,
  stats,
}: {
  userName: string;
  siteTitle: string;
  siteSubtitle: string;
  aboutContent: string;
  stats: { total: number; published: number; drafts: number; views: number; privateArticles: number };
}) {
  const [tab, setTab] = useState<"spaces" | "governance">("spaces");

  return (
    <div className="v2-admin-shell">
      {/* Reuse the EXACT v1 SiteNavigation island — zero visual break between front & back! */}
      <SiteNavigation brandName={siteTitle || "星屿"}>
        <div className="v2-island-tabs" role="tablist" aria-label="工作台视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "spaces"}
            className={tab === "spaces" ? "active" : ""}
            onClick={() => setTab("spaces")}
          >
            知识空间
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "governance"}
            className={tab === "governance" ? "active" : ""}
            onClick={() => setTab("governance")}
          >
            站点与治理
          </button>
        </div>
      </SiteNavigation>

      <main className="v2-main">
        {tab === "spaces" ? (
          <SpacesConsole />
        ) : (
          <GovernanceConsole
            userName={userName}
            initialSiteTitle={siteTitle}
            initialSiteSubtitle={siteSubtitle}
            initialAboutContent={aboutContent}
            stats={stats}
          />
        )}
      </main>
    </div>
  );
}
