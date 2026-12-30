import { sealVaultBlock, sealVaultBlockAsync, wrapInlineVaultMarkdown, type RecipientPublicKey, type VaultSecretPayload } from "./vault.ts";

export type SensitiveFinding = {
  id: string;
  lineStart: number;
  lineEnd: number;
  startOffset: number;
  endOffset: number;
  kind: "credentials" | "text";
  label: string;
  maskedPreview: string;
  rawText: string;
  suggestedPayload: VaultSecretPayload;
};

function maskSecretPreview(raw: string): string {
  const s = raw.trim();
  if (s.length <= 12) return "••••••";
  return `${s.slice(0, 6)}••••••${s.slice(-3)}`;
}

/**
 * Pure client-side detector for legacy plaintext Markdown documents.
 * Finds unencrypted PEM keys, DB URIs, API keys, and credential lines while skipping existing `xingyu-vault` blocks.
 */
export function scanLegacySensitiveSegments(markdown: string): SensitiveFinding[] {
  const lines = markdown.split(/\r?\n/);
  const findings: SensitiveFinding[] = [];

  // Precompute character offsets per line
  const lineOffsets: number[] = [];
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    lineOffsets.push(cursor);
    const hasCRLF = markdown.slice(cursor + lines[i]!.length, cursor + lines[i]!.length + 2) === "\r\n";
    cursor += lines[i]!.length + (hasCRLF ? 2 : 1);
  }

  let insideVaultFence = false;
  let insidePemBlock = false;
  let pemStartLine = 0;
  const pemLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (/^```xingyu-vault\b/i.test(trimmed)) {
      insideVaultFence = true;
      continue;
    }
    if (insideVaultFence) {
      if (/^```\s*$/.test(trimmed)) insideVaultFence = false;
      continue;
    }

    if (/^-----BEGIN\s+[A-Z0-9\s]+PRIVATE KEY-----/.test(trimmed)) {
      insidePemBlock = true;
      pemStartLine = i;
      pemLines.length = 0;
      pemLines.push(rawLine);
      continue;
    }
    if (insidePemBlock) {
      pemLines.push(rawLine);
      if (/^-----END\s+[A-Z0-9\s]+PRIVATE KEY-----/.test(trimmed) || i === lines.length - 1) {
        const block = pemLines.join("\n");
        const startOffset = lineOffsets[pemStartLine]!;
        const endOffset = lineOffsets[i]! + rawLine.length;
        findings.push({
          id: `pem-${pemStartLine + 1}`,
          lineStart: pemStartLine + 1,
          lineEnd: i + 1,
          startOffset,
          endOffset,
          kind: "text",
          label: "私钥文件块 (PEM)",
          maskedPreview: "-----BEGIN PRIVATE KEY----- ••••••",
          rawText: block,
          suggestedPayload: { title: "PEM 私钥块", notes: block },
        });
        insidePemBlock = false;
      }
      continue;
    }

    if (!trimmed || trimmed.includes("`xyv1:")) continue;

    // Database connection URLs with credentials
    const dsnMatch = /\b((?:postgres|postgresql|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s`'"<>]+:[^\s`'"<>]+@[^\s`'"<>]+)/i.exec(rawLine);
    if (dsnMatch) {
      const startOffset = lineOffsets[i]!;
      const endOffset = startOffset + rawLine.length;
      findings.push({
        id: `dsn-${i + 1}`,
        lineStart: i + 1,
        lineEnd: i + 1,
        startOffset,
        endOffset,
        kind: "credentials",
        label: "数据库连接串",
        maskedPreview: maskSecretPreview(dsnMatch[1]!),
        rawText: rawLine,
        suggestedPayload: { title: "数据库连接串", password: dsnMatch[1]! },
      });
      continue;
    }

    // Well-known API / Cloud secret tokens
    const tokenMatch = /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[bpsa]-[A-Za-z0-9-]{16,})\b/.exec(rawLine);
    if (tokenMatch) {
      const startOffset = lineOffsets[i]!;
      const endOffset = startOffset + rawLine.length;
      const prefixLabel = /^([A-Za-z0-9_\u4e00-\u9fa5-]{2,24})\s*[:=：]/.exec(trimmed)?.[1] || "API 访问密钥";
      findings.push({
        id: `tok-${i + 1}`,
        lineStart: i + 1,
        lineEnd: i + 1,
        startOffset,
        endOffset,
        kind: "credentials",
        label: "API / 访问密钥",
        maskedPreview: maskSecretPreview(tokenMatch[1]!),
        rawText: rawLine,
        suggestedPayload: { title: prefixLabel, password: tokenMatch[1]! },
      });
      continue;
    }

    // Explicit credential key=value / key:value lines
    const kvMatch = /^(?:[-*]\s*)?([A-Za-z0-9_\u4e00-\u9fa5\s/-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|密码|口令|密钥|私钥|授权码)[A-Za-z0-9_\u4e00-\u9fa5\s/-]*?)\s*[:=：]\s*(.+)$/i.exec(trimmed);
    if (kvMatch) {
      const keyLabel = kvMatch[1]!.replace(/[`*]/g, "").trim();
      const rawVal = kvMatch[2]!.replace(/^`|`$/g, "").trim();
      if (rawVal.length >= 4 && !/^\*+$|^•+$|^(example|placeholder|your[-_])/i.test(rawVal) && !rawVal.startsWith("xyv1:")) {
        const startOffset = lineOffsets[i]!;
        const endOffset = startOffset + rawLine.length;
        findings.push({
          id: `kv-${i + 1}`,
          lineStart: i + 1,
          lineEnd: i + 1,
          startOffset,
          endOffset,
          kind: "credentials",
          label: keyLabel || "敏感凭据",
          maskedPreview: `${keyLabel}: ${maskSecretPreview(rawVal)}`,
          rawText: rawLine,
          suggestedPayload: {
            title: keyLabel || "敏感凭据",
            password: rawVal,
          },
        });
      }
    }
  }

  return findings;
}

export function replaceFindingsWithVaultBlocks(
  markdown: string,
  findings: readonly SensitiveFinding[],
  selectedIds: readonly string[],
  recipients: readonly RecipientPublicKey[],
): { markdown: string; sealedCount: number } {
  const chosen = findings
    .filter(f => selectedIds.includes(f.id))
    .sort((a, b) => b.startOffset - a.startOffset);

  if (chosen.length === 0) {
    return { markdown, sealedCount: 0 };
  }

  let updated = markdown;
  let sealedCount = 0;

  for (const f of chosen) {
    const slice = updated.slice(f.startOffset, f.endOffset);
    if (slice !== f.rawText) continue;
    const inlineSecret = f.kind === "credentials" ? f.suggestedPayload.password : undefined;
    if (inlineSecret && !/[\r\n]/.test(f.rawText)) {
      const secretIdx = f.rawText.indexOf(inlineSecret);
      if (secretIdx >= 0) {
        const env = sealVaultBlock(
          { title: f.suggestedPayload.title, notes: inlineSecret },
          recipients,
          { publicTitle: f.suggestedPayload.title, mode: "text" },
        );
        const tokenMd = wrapInlineVaultMarkdown(env);
        const before = f.rawText.slice(0, secretIdx).replace(/`$/, "");
        const after = f.rawText.slice(secretIdx + inlineSecret.length).replace(/^`/, "");
        updated = updated.slice(0, f.startOffset) + before + tokenMd + after + updated.slice(f.endOffset);
        sealedCount++;
        continue;
      }
    }
    const env = sealVaultBlock(
      f.suggestedPayload,
      recipients,
      {
        publicTitle: f.suggestedPayload.title,
        mode: f.kind,
      },
    );
    const fence = "```xingyu-vault\n" + JSON.stringify(env, null, 2) + "\n```";
    updated = updated.slice(0, f.startOffset) + fence + updated.slice(f.endOffset);
    sealedCount++;
  }

  return { markdown: updated, sealedCount };
}

export async function replaceFindingsWithVaultBlocksAsync(
  markdown: string,
  findings: readonly SensitiveFinding[],
  selectedIds: readonly string[],
  recipients: readonly RecipientPublicKey[],
): Promise<{ markdown: string; sealedCount: number }> {
  const chosen = findings
    .filter(f => selectedIds.includes(f.id))
    .sort((a, b) => b.startOffset - a.startOffset);

  if (chosen.length === 0) {
    return { markdown, sealedCount: 0 };
  }

  let updated = markdown;
  let sealedCount = 0;

  for (const f of chosen) {
    const slice = updated.slice(f.startOffset, f.endOffset);
    if (slice !== f.rawText) continue;
    const inlineSecret = f.kind === "credentials" ? f.suggestedPayload.password : undefined;
    if (inlineSecret && !/[\r\n]/.test(f.rawText)) {
      const secretIdx = f.rawText.indexOf(inlineSecret);
      if (secretIdx >= 0) {
        const env = await sealVaultBlockAsync(
          { title: f.suggestedPayload.title, notes: inlineSecret },
          recipients,
          { publicTitle: f.suggestedPayload.title, mode: "text" },
        );
        const tokenMd = wrapInlineVaultMarkdown(env);
        const before = f.rawText.slice(0, secretIdx).replace(/`$/, "");
        const after = f.rawText.slice(secretIdx + inlineSecret.length).replace(/^`/, "");
        updated = updated.slice(0, f.startOffset) + before + tokenMd + after + updated.slice(f.endOffset);
        sealedCount++;
        continue;
      }
    }
    const env = await sealVaultBlockAsync(
      f.suggestedPayload,
      recipients,
      {
        publicTitle: f.suggestedPayload.title,
        mode: f.kind,
      },
    );
    const fence = "```xingyu-vault\n" + JSON.stringify(env, null, 2) + "\n```";
    updated = updated.slice(0, f.startOffset) + fence + updated.slice(f.endOffset);
    sealedCount++;
  }

  return { markdown: updated, sealedCount };
}
