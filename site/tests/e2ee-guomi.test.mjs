import test from "node:test";
import assert from "node:assert/strict";
import { sm3Hex, hmacSm3Hex, pbkdf2Sm3, bytesToHex } from "../features/crypto/sm3.ts";
import { sm4EncryptAuthenticated, sm4DecryptAuthenticated, randomBytes } from "../features/crypto/sm4.ts";
import { sm2GenerateKeyPair, sm2Encrypt, sm2Decrypt, sm2ValidatePublic, sm2Fingerprint } from "../features/crypto/sm2.ts";
import { deriveSearchSeedHex, buildBlindSearchTokens, transformOrthogonalVector } from "../features/crypto/blind_index.ts";
import {
  sealVaultBlock, openVaultBlock, parseVaultBlock, vaultSecretToMarkdown,
  sealInlineVaultToken, parseInlineVaultToken,
  sealVaultBlockWithPassphrase, openVaultBlockWithPassphrase,
  sealInlineVaultTokenWithPassphrase, isPassphraseVault,
  sealE2eeDocument, openE2eeDocument, parseE2eeDocument,
  wrapPrivateKeyWithPassphrase, unwrapPrivateKeyWithPassphrase,
  rotateEmbeddedVaultBlocks,
} from "../features/crypto/vault.ts";
import { scanLegacySensitiveSegments, replaceFindingsWithVaultBlocks } from "../features/crypto/legacy-upgrade.ts";

test("SM3 GM/T 0004-2012 standard test vector", () => {
  assert.equal(sm3Hex("abc"), "66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0");
  assert.equal(hmacSm3Hex("key", "hello").length, 64);
  assert.equal(bytesToHex(pbkdf2Sm3("pass", "salt", 10, 16)).length, 32);
});

test("SM4-CTR-HMAC-SM3 roundtrip & tamper fail-closed", () => {
  const key = randomBytes(16);
  const sealed = sm4EncryptAuthenticated(key, "机密正文 secret", { aad: "doc:1" });
  const plain = sm4DecryptAuthenticated(key, sealed, { aad: "doc:1" });
  assert.equal(new TextDecoder().decode(plain), "机密正文 secret");

  const tampered = { ...sealed, ciphertext: new Uint8Array(sealed.ciphertext) };
  tampered.ciphertext[0] ^= 0xff;
  assert.throws(() => sm4DecryptAuthenticated(key, tampered, { aad: "doc:1" }));
  assert.throws(() => sm4DecryptAuthenticated(key, sealed, { aad: "doc:2" }));
});

test("SM2 keypair, encryption/decryption, and wrong-key rejection", () => {
  const k1 = sm2GenerateKeyPair();
  const k2 = sm2GenerateKeyPair();
  assert.equal(sm2ValidatePublic(k1.publicHex), true);
  assert.equal(sm2ValidatePublic("04" + "00".repeat(64)), false);
  const msg = randomBytes(16);
  const ct = sm2Encrypt(k1.publicHex, msg);
  assert.deepEqual(sm2Decrypt(k1.privateHex, ct), msg);
  assert.throws(() => sm2Decrypt(k2.privateHex, ct));
});

test("Blind tokens & orthogonal transform preserve inner product and hide plaintext", () => {
  const { privateHex } = sm2GenerateKeyPair();
  const seed = deriveSearchSeedHex(privateHex);
  const tokens = buildBlindSearchTokens(seed, "数据库连接密码 XingyuSecret");
  assert.ok(tokens.includes("bt_"));
  assert.equal(tokens.includes("数据"), false);
  assert.equal(tokens.toLowerCase().includes("xingyusecret"), false);

  const qTokens = buildBlindSearchTokens(seed, "数据库");
  assert.ok(tokens.split(" ").includes(qTokens.split(" ")[0]));

  const dim = 1536;
  const u = Array.from({ length: dim }, (_, i) => Math.sin(i * 0.13));
  const v = Array.from({ length: dim }, (_, i) => Math.cos(i * 0.07));
  const norm = (arr) => {
    const s = Math.sqrt(arr.reduce((a, b) => a + b * b, 0));
    return arr.map(x => x / s);
  };
  const un = norm(u);
  const vn = norm(v);
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  const rawCos = dot(un, vn);
  const qu = transformOrthogonalVector(seed, un);
  const qv = transformOrthogonalVector(seed, vn);
  const blindCos = dot(qu, qv);
  assert.ok(Math.abs(rawCos - blindCos) < 1e-4, `rawCos=${rawCos} blindCos=${blindCos}`);
  assert.ok(Math.abs(dot(qu, qu) - 1.0) < 1e-4);
});

test("Vault block, full document E2EE, passphrase keyring, and key rotation lock out old key", () => {
  const oldPair = sm2GenerateKeyPair();
  const newPair = sm2GenerateKeyPair();
  const collabPair = sm2GenerateKeyPair();
  const recOld = [
    { kid: "old", publicKey: oldPair.publicHex, fingerprint: sm2Fingerprint(oldPair.publicHex) },
    { kid: "collab", publicKey: collabPair.publicHex, fingerprint: sm2Fingerprint(collabPair.publicHex) },
  ];

  // KeyRing wrap & unwrap
  const wrapped = wrapPrivateKeyWithPassphrase(oldPair.privateHex, "MyPass#2026", { kid: "old" });
  const unlocked = unwrapPrivateKeyWithPassphrase(wrapped, "MyPass#2026");
  assert.equal(unlocked.privateHex, oldPair.privateHex);
  assert.throws(() => unwrapPrivateKeyWithPassphrase(wrapped, "WrongPass"));

  // Vault block multi-recipient
  const vaultEnv = sealVaultBlock({
    title: "生产数据库密码",
    username: "xingyu_admin",
    password: "S3cr3t!Password",
    fields: [{ label: "端口", value: "5432", secret: false }],
  }, recOld, { hint: "仅运维解开" });
  const parsedVault = parseVaultBlock(JSON.stringify(vaultEnv));
  assert.ok(parsedVault);
  assert.equal(openVaultBlock(parsedVault, oldPair.privateHex).password, "S3cr3t!Password");
  assert.equal(openVaultBlock(parsedVault, collabPair.privateHex).username, "xingyu_admin");

  // Full document E2EE
  const docEnv = sealE2eeDocument({
    title: "绝密架构备忘",
    summary: "内部使用",
    tags: ["security"],
    content_markdown: "# Hello\n\n```xingyu-vault\n" + JSON.stringify(vaultEnv) + "\n```",
  }, recOld);
  const parsedDoc = parseE2eeDocument(JSON.stringify(docEnv));
  assert.ok(parsedDoc);
  const openedDoc = openE2eeDocument(parsedDoc, oldPair.privateHex);
  assert.equal(openedDoc.title, "绝密架构备忘");

  // Rotation to newPair ONLY -> oldPair can NO LONGER decrypt rotated doc or vault block!
  const recNew = [{ kid: "new", publicKey: newPair.publicHex, fingerprint: sm2Fingerprint(newPair.publicHex) }];
  const rotatedBlocks = rotateEmbeddedVaultBlocks(openedDoc.content_markdown, oldPair.privateHex, recNew);
  assert.equal(rotatedBlocks.changed, true);
  assert.equal(rotatedBlocks.rotatedCount, 1);
  const rotatedDocEnv = sealE2eeDocument({ ...openedDoc, content_markdown: rotatedBlocks.markdown }, recNew);

  assert.throws(() => openE2eeDocument(rotatedDocEnv, oldPair.privateHex));
  const reopenedNew = openE2eeDocument(rotatedDocEnv, newPair.privateHex);
  assert.equal(reopenedNew.title, "绝密架构备忘");

  const plainMd = vaultSecretToMarkdown({
    title: "选区密码卡",
    username: "ops-admin",
    password: "P@ssw0rd#2026",
    url: "https://internal.example",
    fields: [{ label: "TOTP", value: "123456", secret: true }],
    notes: "仅限内网环境使用",
  });
  assert.match(plainMd, /^### 选区密码卡/);
  assert.match(plainMd, /ops-admin/);
  assert.match(plainMd, /P@ssw0rd#2026/);
  assert.match(plainMd, /TOTP：`123456`/);
  assert.match(plainMd, /仅限内网环境使用/);
});

test("Legacy secret scanner identifies DSN, tokens, passwords and converts into sealed vault blocks", () => {
  const kp = sm2GenerateKeyPair();
  const fp = sm2Fingerprint(kp.publicHex);
  const rec = [{ kid: "sm2-leg", publicKey: kp.publicHex, fingerprint: fp }];

  const sample = [
    "# 生产环境备忘录",
    "数据库连接：postgres://admin:SuperDbPass99@10.0.0.5:5432/prod",
    "OpenAI_Key = sk-proj-abcdef1234567890abcdef12",
    "管理员密码：MyAdminPass#2026",
    "普通说明段落不会误伤。",
  ].join("\n");

  const findings = scanLegacySensitiveSegments(sample);
  assert.equal(findings.length, 3);
  const { markdown, sealedCount } = replaceFindingsWithVaultBlocks(
    sample,
    findings,
    findings.map(f => f.id),
    rec,
  );
  assert.equal(sealedCount, 3);
  assert.ok(!markdown.includes("SuperDbPass99"));
  assert.ok(!markdown.includes("sk-proj-abcdef1234567890abcdef12"));
  assert.ok(!markdown.includes("MyAdminPass#2026"));
  assert.ok(markdown.includes("管理员密码：`xyv1:"));
  assert.ok(markdown.includes("普通说明段落不会误伤。"));
  assert.equal(scanLegacySensitiveSegments(markdown).length, 0);

  // Inline xyv1 token roundtrip + key rotation
  const inlineSealed = sealInlineVaultToken("RootSecret!99", rec, "数据库密码");
  assert.match(inlineSealed.markdown, /^`xyv1:[A-Za-z0-9_-]+`$/);
  const parsedInline = parseInlineVaultToken(inlineSealed.markdown);
  assert.ok(parsedInline);
  assert.equal(openVaultBlock(parsedInline, kp.privateHex).notes, "RootSecret!99");
  const kpNew = sm2GenerateKeyPair();
  const rotatedInline = rotateEmbeddedVaultBlocks(`密钥：${inlineSealed.markdown}，记住`, kp.privateHex, [{
    kid: "new-inline",
    publicKey: kpNew.publicHex,
    fingerprint: sm2Fingerprint(kpNew.publicHex),
  }]);
  assert.equal(rotatedInline.rotatedCount, 1);
  const reopenedRotated = parseInlineVaultToken(rotatedInline.markdown.match(/`xyv1:[A-Za-z0-9_-]+`/)?.[0] || "");
  assert.ok(reopenedRotated);
  assert.equal(openVaultBlock(reopenedRotated, kpNew.privateHex).notes, "RootSecret!99");
  assert.throws(() => openVaultBlock(reopenedRotated, kp.privateHex));

  // Per-secret independent passphrase (isolated from SM2 master key)
  const customPassInline = sealInlineVaultTokenWithPassphrase("IndependentSecret#88", "MyUniquePin!2026", "独立密文");
  const parsedCustom = parseInlineVaultToken(customPassInline.markdown);
  assert.ok(parsedCustom && isPassphraseVault(parsedCustom));
  assert.throws(() => openVaultBlock(parsedCustom, kpNew.privateHex));
  assert.throws(() => openVaultBlockWithPassphrase(parsedCustom, "WrongPin"));
  assert.equal(openVaultBlockWithPassphrase(parsedCustom, "MyUniquePin!2026").notes, "IndependentSecret#88");

  const customBlock = sealVaultBlockWithPassphrase({ title: "孤立凭据", password: "BlockPin#99" }, "PerCardPass#1", { mode: "credentials" });
  assert.equal(isPassphraseVault(customBlock), true);
  assert.equal(openVaultBlockWithPassphrase(customBlock, "PerCardPass#1").password, "BlockPin#99");
});
