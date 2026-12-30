import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, publicEncrypt, privateDecrypt, constants as cryptoConstants } from "node:crypto";
import {
  AES256KeyBytes,
  AESGCMNonceBytes,
  AESGCMTagBytes,
  PBKDF2_ITERATIONS,
  RSA_ALG_LABEL,
  RSA_MIN_BITS,
  RSA_SUITE_ID,
  aesGcmDecrypt,
  aesGcmEncrypt,
  buildRsaBlindSearchTokens,
  decryptKeyBackupAesGcm,
  deriveRsaSearchSeedHex,
  encryptKeyBackupAesGcm,
  isPemLikeKey,
  pbkdf2Sha256,
  rsaFingerprint,
  rsaGenerateKeyPair,
  rsaNormalizePem,
  rsaParsePrivatePem,
  rsaParsePublicPem,
  rsaPublicFromPrivate,
  rsaUnwrapDEK,
  rsaValidatePrivate,
  rsaValidatePublic,
  rsaWrapDEK,
  transformRsaOrthogonalVector,
} from "../features/crypto/rsa.ts";
import { sm2Fingerprint, sm2GenerateKeyPair } from "../features/crypto/sm2.ts";
import { bytesToHex, utf8ToBytes } from "../features/crypto/sm3.ts";
import {
  E2EE_SUITE,
  E2EE_SUITES,
  createKeyIdentityFromPrivateKeyAsync,
  detectSuiteFromPrivateKey,
  detectSuiteFromPublicKey,
  expectedRecipientAlg,
  generateFreshKeyPairWithPassphraseAsync,
  isPinLockedPayload,
  isSupportedSuite,
  openE2eeChunkAsync,
  openE2eeDocument,
  openE2eeDocumentAsync,
  openVaultBlock,
  openVaultBlockAsync,
  parseE2eeDocument,
  parseInlineVaultToken,
  parseVaultBlock,
  registerKeyLease,
  rotateEmbeddedVaultBlocksAsync,
  sealE2eeChunkAsync,
  sealE2eeDocument,
  sealE2eeDocumentAsync,
  sealInlineVaultToken,
  sealInlineVaultTokenAsync,
  sealVaultBlock,
  sealVaultBlockAsync,
  sealVaultBlockWithPinAsync,
  setE2eeAccountScope,
  setUnlockedKeySession,
  tryOpenVaultEnvelopeWithLeasesAsync,
  unlockPinLockedPayloadAsync,
  unwrapPrivateKeyWithPassphrase,
  unwrapPrivateKeyWithPassphraseAsync,
  wrapPrivateKeyWithPassphraseAsync,
} from "../features/crypto/vault.ts";

const rsaPairCache = [];
async function getRsaPair(index = 0) {
  while (rsaPairCache.length <= index) {
    rsaPairCache.push(await rsaGenerateKeyPair(2048));
  }
  return rsaPairCache[index];
}

test("Dual-suite constants match Go guomi contract", () => {
  assert.equal(RSA_SUITE_ID, "RSA-OAEP-SHA256-AES-256-GCM");
  assert.equal(RSA_ALG_LABEL, "RSA-OAEP-SHA256");
  assert.equal(PBKDF2_ITERATIONS, 120000);
  assert.equal(AES256KeyBytes, 32);
  assert.equal(AESGCMNonceBytes, 12);
  assert.equal(AESGCMTagBytes, 16);
  assert.equal(RSA_MIN_BITS, 2048);
  assert.equal(E2EE_SUITE, "SM2-SM4-CTR-SM3");
  assert.equal(E2EE_SUITES.SM2, "SM2-SM4-CTR-SM3");
  assert.equal(E2EE_SUITES.RSA, "RSA-OAEP-SHA256-AES-256-GCM");
  assert.equal(isSupportedSuite(E2EE_SUITE), true);
  assert.equal(isSupportedSuite(RSA_SUITE_ID), true);
  assert.equal(isSupportedSuite("UNKNOWN-SUITE"), false);
  assert.equal(expectedRecipientAlg(E2EE_SUITE), "SM2");
  assert.equal(expectedRecipientAlg(RSA_SUITE_ID), "RSA-OAEP-SHA256");
});

test("RSA keygen, PKCS#1 normalization, validation, and SHA-256 SPKI fingerprint", async () => {
  const pair = await getRsaPair(0);
  assert.match(pair.privatePem, /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n$/);
  assert.match(pair.publicPem, /^-----BEGIN PUBLIC KEY-----\n[\s\S]+\n-----END PUBLIC KEY-----\n$/);
  assert.equal(await rsaValidatePublic(pair.publicPem), true);
  assert.equal(await rsaValidatePrivate(pair.privatePem), true);
  assert.equal(await rsaPublicFromPrivate(pair.privatePem), pair.publicPem);

  // Fingerprint must be exact full 64-hex SHA-256 of canonical SPKI DER.
  const fp = await rsaFingerprint(pair.publicPem);
  assert.equal(fp.length, 64);
  const spkiB64 = pair.publicPem.replace(/-----.*-----|\s+/g, "");
  const expectedFp = createHash("sha256").update(Buffer.from(spkiB64, "base64")).digest("hex");
  assert.equal(fp, expectedFp);

  // Normalize escaped newline & base64: (padded and unpadded)
  const escaped = pair.privatePem.replaceAll("\n", "\\n");
  const b64Padded = "base64:" + Buffer.from(pair.privatePem, "utf8").toString("base64");
  const b64Unpadded = b64Padded.replace(/=+$/, "");
  assert.equal(rsaNormalizePem(escaped), pair.privatePem.trim());
  assert.equal(rsaNormalizePem(b64Padded), pair.privatePem.trim());
  assert.equal(rsaNormalizePem(b64Unpadded), pair.privatePem.trim());
  assert.equal(isPemLikeKey(b64Padded), true);
  assert.equal((await rsaParsePrivatePem(b64Unpadded)).fingerprint, fp);

  // PKCS#1 RSA public & private keys must canonicalize cleanly to SPKI / PKCS#8.
  const pkcs1Pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "pkcs1", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  const parsedPub1 = await rsaParsePublicPem(pkcs1Pair.publicKey);
  const parsedPriv1 = await rsaParsePrivatePem(pkcs1Pair.privateKey);
  assert.equal(parsedPub1.fingerprint, parsedPriv1.fingerprint);
  assert.match(parsedPub1.canonicalPem, /^-----BEGIN PUBLIC KEY-----/);
  assert.match(parsedPriv1.canonicalPrivatePem, /^-----BEGIN PRIVATE KEY-----/);

  // Reject weak <2048-bit RSA keys and non-RSA keys.
  await assert.rejects(() => rsaGenerateKeyPair(1024));
  const weakPair = generateKeyPairSync("rsa", {
    modulusLength: 1024,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  assert.equal(await rsaValidatePublic(weakPair.publicKey), false);
  assert.equal(await rsaValidatePrivate(weakPair.privateKey), false);

  const ecPair = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  assert.equal(await rsaValidatePublic(ecPair.publicKey), false);
  assert.equal(await rsaValidatePrivate(ecPair.privateKey), false);
});

test("RSA-OAEP-SHA256 DEK wrap/unwrap and AES-256-GCM tamper fail-closed", async () => {
  const pair1 = await getRsaPair(0);
  const pair2 = await getRsaPair(1);
  const dek = globalThis.crypto.getRandomValues(new Uint8Array(AES256KeyBytes));

  const wrapped = await rsaWrapDEK(pair1.publicPem, dek);
  assert.deepEqual(await rsaUnwrapDEK(pair1.privatePem, wrapped), dek);
  await assert.rejects(() => rsaUnwrapDEK(pair2.privatePem, wrapped));

  // Verify wire-level parity with Node OpenSSL RSA-OAEP SHA-256 (same spec Go uses).
  const nodeDec = privateDecrypt(
    { key: pair1.privatePem, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(wrapped),
  );
  assert.deepEqual(new Uint8Array(nodeDec), dek);
  const nodeEnc = publicEncrypt(
    { key: pair1.publicPem, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(dek),
  );
  assert.deepEqual(await rsaUnwrapDEK(pair1.privatePem, new Uint8Array(nodeEnc)), dek);

  // AES-256-GCM separated IV (12B) + tag (16B) + AAD
  const aad = utf8ToBytes("xingyu-doc-e2ee/v1:test");
  const plaintext = utf8ToBytes("International suite confidential payload");
  const sealed = await aesGcmEncrypt(dek, plaintext, aad);
  assert.equal(sealed.iv.length, AESGCMNonceBytes);
  assert.equal(sealed.tag.length, AESGCMTagBytes);
  assert.deepEqual(await aesGcmDecrypt(dek, sealed, aad), plaintext);

  // Tamper ciphertext, tag, AAD, wrong key, wrong lengths -> must fail closed.
  const badCt = { ...sealed, ciphertext: new Uint8Array(sealed.ciphertext) };
  badCt.ciphertext[0] ^= 0xff;
  await assert.rejects(() => aesGcmDecrypt(dek, badCt, aad));

  const badTag = { ...sealed, tag: new Uint8Array(sealed.tag) };
  badTag.tag[0] ^= 0x01;
  await assert.rejects(() => aesGcmDecrypt(dek, badTag, aad));

  await assert.rejects(() => aesGcmDecrypt(dek, sealed, utf8ToBytes("wrong-aad")));
  const otherKey = globalThis.crypto.getRandomValues(new Uint8Array(AES256KeyBytes));
  await assert.rejects(() => aesGcmDecrypt(otherKey, sealed, aad));
  await assert.rejects(() => aesGcmEncrypt(new Uint8Array(16), plaintext, aad));
});

test("RSA PBKDF2-HMAC-SHA256 backup envelope, blind tokens, and orthogonal transform", async () => {
  const pair = await getRsaPair(0);
  const derived = await pbkdf2Sha256("passphrase", utf8ToBytes("salt"), 10, 32);
  assert.equal(derived.length, 32);

  // Go PassphraseBackupEnvelope shape
  const env = await encryptKeyBackupAesGcm("StrongPass#2026", utf8ToBytes(pair.privatePem));
  assert.equal(env.v, 1);
  assert.equal(env.type, "xingyu-keyring-backup");
  assert.equal(env.kdf, "PBKDF2-HMAC-SHA256");
  assert.equal(env.iterations, PBKDF2_ITERATIONS);
  assert.equal(env.cipher, "AES-256-GCM");
  assert.equal(env.salt.length, 32);
  assert.equal(env.iv.length, 24);
  assert.equal(env.tag.length, 32);

  const recovered = await decryptKeyBackupAesGcm("StrongPass#2026", env);
  assert.equal(new TextDecoder().decode(recovered), pair.privatePem);
  await assert.rejects(() => decryptKeyBackupAesGcm("WrongPass#2026", env));
  await assert.rejects(() => encryptKeyBackupAesGcm("short", utf8ToBytes("x")));
  await assert.rejects(() => decryptKeyBackupAesGcm("StrongPass#2026", { ...env, iterations: 1000 }));

  // Blind tokens & orthogonal inner-product-preserving transform
  const seed = await deriveRsaSearchSeedHex(pair.privatePem);
  assert.equal(seed.length, 64);
  const toks1 = await buildRsaBlindSearchTokens(seed, "Deployment port 8080 SecretToken", 64);
  const toks2 = await buildRsaBlindSearchTokens(seed, "deployment PORT 8080 secrettoken", 64);
  assert.equal(toks1, toks2);
  assert.ok(toks1.includes("bt_"));
  assert.equal(toks1.toLowerCase().includes("secrettoken"), false);

  const dim = 1536;
  const u = Array.from({ length: dim }, (_, i) => Math.sin(i * 0.17));
  const v = Array.from({ length: dim }, (_, i) => Math.cos(i * 0.11));
  const norm = arr => {
    const s = Math.sqrt(arr.reduce((a, b) => a + b * b, 0));
    return arr.map(x => x / s);
  };
  const un = norm(u);
  const vn = norm(v);
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  const qu = await transformRsaOrthogonalVector(seed, un);
  const qv = await transformRsaOrthogonalVector(seed, vn);
  assert.ok(Math.abs(dot(un, vn) - dot(qu, qv)) < 1e-4);
  assert.ok(Math.abs(dot(qu, qu) - 1.0) < 1e-4);
});

test("Dual-suite vault, document, chunk, PIN lock, rotation, cross-suite migration, and SM2 regression", async () => {
  const rsa1 = await getRsaPair(0);
  const rsa2 = await getRsaPair(1);
  const sm2a = sm2GenerateKeyPair();
  const sm2b = sm2GenerateKeyPair();
  const fpRsa1 = await rsaFingerprint(rsa1.publicPem);
  const fpRsa2 = await rsaFingerprint(rsa2.publicPem);
  const fpSm2a = sm2Fingerprint(sm2a.publicHex);
  const fpSm2b = sm2Fingerprint(sm2b.publicHex);

  assert.equal(detectSuiteFromPublicKey(rsa1.publicPem), RSA_SUITE_ID);
  assert.equal(detectSuiteFromPrivateKey(rsa1.privatePem), RSA_SUITE_ID);
  assert.equal(detectSuiteFromPublicKey(sm2a.publicHex), E2EE_SUITE);
  assert.equal(detectSuiteFromPrivateKey(sm2a.privateHex), E2EE_SUITE);

  const recRsa1 = [{ kid: "rsa-k1", publicKey: rsa1.publicPem, fingerprint: fpRsa1, suite: RSA_SUITE_ID }];
  const recRsa2 = [{ kid: "rsa-k2", publicKey: rsa2.publicPem, fingerprint: fpRsa2, suite: RSA_SUITE_ID }];
  const recSm2a = [{ kid: "sm2-k1", publicKey: sm2a.publicHex, fingerprint: fpSm2a, suite: E2EE_SUITE }];
  const recSm2b = [{ kid: "sm2-k2", publicKey: sm2b.publicHex, fingerprint: fpSm2b, suite: E2EE_SUITE }];

  // Mixing SM2 and RSA recipients in one envelope must be rejected.
  await assert.rejects(() => sealE2eeDocumentAsync(
    { title: "mix", summary: "", tags: [], content_markdown: "x" },
    [...recRsa1, ...recSm2a],
  ));

  // RSA KeyRing wrap/unwrap & Go flat backup envelope unwrap
  const rsaWrapped = await wrapPrivateKeyWithPassphraseAsync(rsa1.privatePem, "VaultPass#2026", {
    kid: "rsa-k1",
    label: "Primary RSA",
    iterations: 2000,
  });
  assert.equal(rsaWrapped.suite, RSA_SUITE_ID);
  assert.equal(rsaWrapped.kdf.alg, "PBKDF2-HMAC-SHA256");
  assert.throws(() => unwrapPrivateKeyWithPassphrase(rsaWrapped, "VaultPass#2026"));
  const rsaUnlocked = await unwrapPrivateKeyWithPassphraseAsync(rsaWrapped, "VaultPass#2026");
  assert.equal(rsaUnlocked.suite, RSA_SUITE_ID);
  assert.equal(rsaUnlocked.fingerprint, fpRsa1);
  assert.equal(rsaUnlocked.privateHex, rsa1.privatePem);
  await assert.rejects(() => unwrapPrivateKeyWithPassphraseAsync(rsaWrapped, "WrongPass#2026"));

  const goFlatBackup = await encryptKeyBackupAesGcm("GoPass#2026", utf8ToBytes(rsa1.privatePem));
  const flatUnlocked = await unwrapPrivateKeyWithPassphraseAsync(goFlatBackup, "GoPass#2026");
  assert.equal(flatUnlocked.suite, RSA_SUITE_ID);
  assert.equal(flatUnlocked.fingerprint, fpRsa1);

  // Full document E2EE + embedded vault fence + inline xyv1 token + chunk
  const vaultEnv = await sealVaultBlockAsync(
    { title: "Prod DB", username: "admin", password: "DbPassword!9" },
    [...recRsa1, ...recRsa2],
    { hint: "ops only", mode: "credentials" },
  );
  assert.equal(vaultEnv.suite, RSA_SUITE_ID);
  assert.equal(vaultEnv.recipients.every(r => r.alg === RSA_ALG_LABEL), true);
  assert.ok(parseVaultBlock(JSON.stringify(vaultEnv)));
  assert.throws(() => openVaultBlock(vaultEnv, rsa1.privatePem));
  assert.equal((await openVaultBlockAsync(vaultEnv, rsa1.privatePem)).password, "DbPassword!9");
  assert.equal((await openVaultBlockAsync(vaultEnv, rsa2.privatePem)).username, "admin");
  await assert.rejects(() => openVaultBlockAsync(vaultEnv, sm2a.privateHex));

  // Reject mismatched alg vs suite
  const badAlgVault = JSON.stringify({
    ...vaultEnv,
    recipients: [{ ...vaultEnv.recipients[0], alg: "SM2" }],
  });
  assert.equal(parseVaultBlock(badAlgVault), null);

  const inlineRsa = await sealInlineVaultTokenAsync("InlineSecret!42", recRsa1, "Inline RSA");
  const parsedInline = parseInlineVaultToken(inlineRsa.markdown);
  assert.ok(parsedInline && parsedInline.suite === RSA_SUITE_ID);
  assert.equal((await openVaultBlockAsync(parsedInline, rsa1.privatePem)).notes, "InlineSecret!42");

  // Double-layer RSA + PBKDF2-HMAC-SHA256 / AES-256-GCM PIN lock
  const pinEnv = await sealVaultBlockWithPinAsync(
    { title: "Double RSA", notes: "UltraSecret#77" },
    recRsa1,
    "PinRSA!2026",
    { iterations: 2000 },
  );
  assert.equal(pinEnv.suite, RSA_SUITE_ID);
  assert.equal(pinEnv.requiresPin, true);
  const outerPin = await openVaultBlockAsync(pinEnv, rsa1.privatePem);
  assert.equal(isPinLockedPayload(outerPin), true);
  assert.equal(outerPin.pinLock?.alg, "PBKDF2-HMAC-SHA256");
  assert.equal(outerPin.notes, undefined);
  await assert.rejects(() => unlockPinLockedPayloadAsync(outerPin, "BadPin"));
  assert.equal((await unlockPinLockedPayloadAsync(outerPin, "PinRSA!2026")).notes, "UltraSecret#77");

  // Document envelope roundtrip with non-ASCII kid (UTF-8 AAD byte length parity)
  const docEnv = await sealE2eeDocumentAsync(
    {
      title: "International Doc",
      summary: "Dual suite",
      tags: ["rsa"],
      content_markdown: "```xingyu-vault\n" + JSON.stringify(vaultEnv) + "\n```\n" + inlineRsa.markdown,
    },
    [{ kid: "rsa-中文-1", publicKey: rsa1.publicPem, fingerprint: fpRsa1, suite: RSA_SUITE_ID }],
  );
  assert.ok(parseE2eeDocument(JSON.stringify(docEnv)));
  assert.throws(() => openE2eeDocument(docEnv, rsa1.privatePem));
  const openedDoc = await openE2eeDocumentAsync(docEnv, rsa1.privatePem);
  assert.equal(openedDoc.title, "International Doc");
  await assert.rejects(() => openE2eeDocumentAsync(docEnv, rsa2.privatePem));

  // Chunk roundtrip
  const chunkEnv = await sealE2eeChunkAsync({ title: "T", ast_path: "H1", snippet: "Chunk secret" }, recRsa1);
  assert.equal(chunkEnv.suite, RSA_SUITE_ID);
  assert.equal((await openE2eeChunkAsync(JSON.stringify(chunkEnv), rsa1.privatePem))?.snippet, "Chunk secret");
  assert.equal(await openE2eeChunkAsync(JSON.stringify(chunkEnv), rsa2.privatePem), null);

  // Rotate RSA -> new RSA (old RSA locked out)
  const rotRsa = await rotateEmbeddedVaultBlocksAsync(openedDoc.content_markdown, rsa1.privatePem, recRsa2);
  assert.equal(rotRsa.changed, true);
  assert.equal(rotRsa.rotatedCount, 2);
  const rotFence = /```xingyu-vault\n([\s\S]*?)\n```/.exec(rotRsa.markdown)?.[1];
  const rotFenceEnv = parseVaultBlock(rotFence || "");
  assert.ok(rotFenceEnv);
  await assert.rejects(() => openVaultBlockAsync(rotFenceEnv, rsa1.privatePem));
  assert.equal((await openVaultBlockAsync(rotFenceEnv, rsa2.privatePem)).password, "DbPassword!9");

  // Cross-suite migration: RSA -> SM2 and SM2 -> RSA
  const rsaToSm2 = await rotateEmbeddedVaultBlocksAsync(rotRsa.markdown, rsa2.privatePem, recSm2a);
  assert.equal(rsaToSm2.rotatedCount, 2);
  const migratedSm2Inline = parseInlineVaultToken(rsaToSm2.markdown.match(/`xyv1:[A-Za-z0-9_-]+`/)?.[0] || "");
  assert.ok(migratedSm2Inline && migratedSm2Inline.suite === E2EE_SUITE);
  assert.equal(openVaultBlock(migratedSm2Inline, sm2a.privateHex).notes, "InlineSecret!42");

  const sm2ToRsa = await rotateEmbeddedVaultBlocksAsync(rsaToSm2.markdown, sm2a.privateHex, recRsa1);
  assert.equal(sm2ToRsa.rotatedCount, 2);
  const migratedRsaInline = parseInlineVaultToken(sm2ToRsa.markdown.match(/`xyv1:[A-Za-z0-9_-]+`/)?.[0] || "");
  assert.ok(migratedRsaInline && migratedRsaInline.suite === RSA_SUITE_ID);
  assert.equal((await openVaultBlockAsync(migratedRsaInline, rsa1.privatePem)).notes, "InlineSecret!42");

  // Lease resolution works cleanly for RSA and isolates SM2 leases
  setUnlockedKeySession(null);
  setE2eeAccountScope("dual-test");
  const sm2Inline = parseInlineVaultToken(sealInlineVaultToken("sm2-only", recSm2b, "SM2").markdown);
  const rsaIdentity = await createKeyIdentityFromPrivateKeyAsync(rsa1.privatePem, "rsa-k1", "RSA");
  registerKeyLease(rsaIdentity, 3000);
  assert.equal((await tryOpenVaultEnvelopeWithLeasesAsync(migratedRsaInline)).state, "unlocked");
  assert.equal((await tryOpenVaultEnvelopeWithLeasesAsync(sm2Inline)).state, "locked-sm2");
  setE2eeAccountScope("other-account");
  assert.equal((await tryOpenVaultEnvelopeWithLeasesAsync(migratedRsaInline)).state, "locked-sm2");
  setUnlockedKeySession(null);

  // Sync SM2 regression remains 100% intact
  const sm2Vault = sealVaultBlock({ title: "SM2 Card", notes: "guomi-ok" }, recSm2a);
  assert.equal(openVaultBlock(sm2Vault, sm2a.privateHex).notes, "guomi-ok");
  const sm2Doc = sealE2eeDocument({ title: "SM2 Doc", summary: "", tags: [], content_markdown: "body" }, recSm2a);
  assert.equal(openE2eeDocument(sm2Doc, sm2a.privateHex).title, "SM2 Doc");

  // generateFreshKeyPairWithPassphraseAsync smoke for RSA
  const fresh = await generateFreshKeyPairWithPassphraseAsync("FreshPass#2026", "Fresh RSA", RSA_SUITE_ID);
  assert.equal(fresh.wrapped.suite, RSA_SUITE_ID);
  assert.ok(fresh.unlocked.kid.startsWith("rsa-"));
  assert.equal(fresh.unlocked.fingerprint.length, 64);
  assert.equal(bytesToHex(utf8ToBytes("a")), "61");
});
