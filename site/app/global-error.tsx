"use client";

import StatusPage from "@/features/islands/status-page";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body style={{ margin: 0 }}>
        <StatusPage code={500} digest={error.digest} onRetry={reset} />
      </body>
    </html>
  );
}
