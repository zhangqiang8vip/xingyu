"use client";

import { useEffect } from "react";
import StatusPage from "@/features/islands/status-page";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[xingyu:error-boundary]", error);
  }, [error]);

  return <StatusPage code={500} digest={error.digest} onRetry={reset} />;
}
