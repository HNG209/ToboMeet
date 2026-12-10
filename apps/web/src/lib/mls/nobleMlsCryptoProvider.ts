// apps/web/src/lib/mls/nobleMlsCryptoProvider.ts
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hmac } from "@noble/hashes/hmac.js";
import {
  extract as hkdfExtract,
  expand as hkdfExpand,
} from "@noble/hashes/hkdf.js";
import { gcm } from "@noble/ciphers/aes.js";
import type { CryptoProvider, Ciphersuite, CiphersuiteImpl } from "ts-mls";

const textEncoder = new TextEncoder();

// RFC 9180 constants for DHKEM(X25519, HKDF-SHA256) + HKDF-SHA256 + AES-128-GCM
const HPKE_VERSION = textEncoder.encode("HPKE-v1");
const KEM_SUITE_ID = concatBytes(
  textEncoder.encode("KEM"),
  new Uint8Array([0x00, 0x20]), // KemId.DhkemX25519HkdfSha256 = 0x0020
);
const HPKE_SUITE_ID = concatBytes(
  textEncoder.encode("HPKE"),
  new Uint8Array([0x00, 0x20]), // KEM: DHKEM-X25519-HKDF-SHA256 (0x0020)
  new Uint8Array([0x00, 0x01]), // KDF: HKDF-SHA256 (0x0001)
  new Uint8Array([0x00, 0x01]), // AEAD: AES-128-GCM (0x0001)
);
const EMPTY_BYTES = new Uint8Array(0);
const LABEL_DKP_PRK = textEncoder.encode("dkp_prk");
const LABEL_SK = textEncoder.encode("sk");
const LABEL_EAE_PRK = textEncoder.encode("eae_prk");
const LABEL_SHARED_SECRET = textEncoder.encode("shared_secret");
const LABEL_PSK_ID_HASH = textEncoder.encode("psk_id_hash");
const LABEL_INFO_HASH = textEncoder.encode("info_hash");
const LABEL_SECRET = textEncoder.encode("secret");
const LABEL_KEY = textEncoder.encode("key");
const LABEL_BASE_NONCE = textEncoder.encode("base_nonce");
const LABEL_EXP = textEncoder.encode("exp");
const LABEL_SEC = textEncoder.encode("sec");

interface NobleRawKey {
  type: "public" | "private";
  raw: Uint8Array;
  extractable: boolean;
  algorithm: KeyAlgorithm;
  usages: KeyUsage[];
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

function i2osp2(n: number): Uint8Array {
  return new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function labeledExtract(
  salt: Uint8Array,
  label: Uint8Array,
  ikm: Uint8Array,
  suiteId: Uint8Array,
): Uint8Array {
  const labeledIkm = concatBytes(HPKE_VERSION, suiteId, label, ikm);
  return hkdfExtract(sha256, labeledIkm, salt.byteLength > 0 ? salt : undefined);
}

function labeledExpand(
  prk: Uint8Array,
  label: Uint8Array,
  info: Uint8Array,
  length: number,
  suiteId: Uint8Array,
): Uint8Array {
  const labeledInfo = concatBytes(
    i2osp2(length),
    HPKE_VERSION,
    suiteId,
    label,
    info,
  );
  return hkdfExpand(sha256, prk, labeledInfo, length);
}

function wrapPublicKey(raw: Uint8Array): any {
  const copy = new Uint8Array(raw);
  const key: NobleRawKey = {
    type: "public",
    raw: copy,
    extractable: true,
    algorithm: { name: "X25519" },
    usages: [],
  };
  return key;
}

function wrapPrivateKey(raw: Uint8Array): any {
  const copy = new Uint8Array(raw);
  const key: NobleRawKey = {
    type: "private",
    raw: copy,
    extractable: true,
    algorithm: { name: "X25519" },
    usages: ["deriveBits"],
  };
  return key;
}

function unwrapRawKey(key: any, expectedType: "public" | "private"): Uint8Array {
  if (key instanceof Uint8Array) return key;
  if (key && key.raw instanceof Uint8Array && key.type === expectedType) {
    return key.raw;
  }
  throw new Error(`Invalid Noble X25519 ${expectedType} key`);
}

function dhkemDeriveKeyPair(ikm: Uint8Array): {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
} {
  const dkpPrk = labeledExtract(EMPTY_BYTES, LABEL_DKP_PRK, ikm, KEM_SUITE_ID);
  const sk = labeledExpand(dkpPrk, LABEL_SK, EMPTY_BYTES, 32, KEM_SUITE_ID);
  const pk = x25519.getPublicKey(sk);
  return { privateKey: sk, publicKey: pk };
}

function dhkemExtractAndExpand(dh: Uint8Array, kemContext: Uint8Array): Uint8Array {
  const eaePrk = labeledExtract(EMPTY_BYTES, LABEL_EAE_PRK, dh, KEM_SUITE_ID);
  return labeledExpand(
    eaePrk,
    LABEL_SHARED_SECRET,
    kemContext,
    32,
    KEM_SUITE_ID,
  );
}

function dhkemEncap(pkR: Uint8Array): { sharedSecret: Uint8Array; enc: Uint8Array } {
  const skE = x25519.utils.randomSecretKey();
  const pkE = x25519.getPublicKey(skE);
  const dh = x25519.getSharedSecret(skE, pkR);
  const kemContext = concatBytes(pkE, pkR);
  const sharedSecret = dhkemExtractAndExpand(dh, kemContext);
  return { sharedSecret, enc: pkE };
}

function dhkemDecap(enc: Uint8Array, skR: Uint8Array): Uint8Array {
  const pkR = x25519.getPublicKey(skR);
  const dh = x25519.getSharedSecret(skR, enc);
  const kemContext = concatBytes(enc, pkR);
  return dhkemExtractAndExpand(dh, kemContext);
}

function hpkeKeyScheduleBase(sharedSecret: Uint8Array, info: Uint8Array): {
  key: Uint8Array;
  baseNonce: Uint8Array;
  exporterSecret: Uint8Array;
} {
  const pskIdHash = labeledExtract(
    EMPTY_BYTES,
    LABEL_PSK_ID_HASH,
    EMPTY_BYTES,
    HPKE_SUITE_ID,
  );
  const infoHash = labeledExtract(
    EMPTY_BYTES,
    LABEL_INFO_HASH,
    info,
    HPKE_SUITE_ID,
  );
  const keyScheduleContext = concatBytes(
    new Uint8Array([0x00]), // mode_base = 0x00
    pskIdHash,
    infoHash,
  );
  const secret = labeledExtract(
    sharedSecret,
    LABEL_SECRET,
    EMPTY_BYTES,
    HPKE_SUITE_ID,
  );
  const key = labeledExpand(
    secret,
    LABEL_KEY,
    keyScheduleContext,
    16, // AES-128-GCM key length
    HPKE_SUITE_ID,
  );
  const baseNonce = labeledExpand(
    secret,
    LABEL_BASE_NONCE,
    keyScheduleContext,
    12, // AES-128-GCM nonce length
    HPKE_SUITE_ID,
  );
  const exporterSecret = labeledExpand(
    secret,
    LABEL_EXP,
    keyScheduleContext,
    32, // HKDF-SHA256 Nh
    HPKE_SUITE_ID,
  );
  return { key, baseNonce, exporterSecret };
}

/**
 * Pure-JS CryptoProvider cho bộ mã MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519
 * dựa trên @noble/curves, @noble/hashes và @noble/ciphers.
 * Tương thích hoàn toàn theo RFC 9180 & RFC 9420 với WebCrypto trên trình duyệt hiện đại,
 * giúp chạy ổn định trên Electron 28 (Chromium 120) và các trình duyệt chưa hỗ trợ SubtleCrypto Ed25519/X25519.
 */
export const nobleX25519Ed25519CryptoProvider: CryptoProvider = {
  async getCiphersuiteImpl(cs: Ciphersuite): Promise<CiphersuiteImpl> {
    if (cs.name !== "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519") {
      throw new Error(
        `nobleX25519Ed25519CryptoProvider chỉ hỗ trợ MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519 (nhận được ${cs.name})`,
      );
    }

    return {
      name: cs.name,
      rng: {
        randomBytes(n: number): Uint8Array {
          const out = new Uint8Array(n);
          globalThis.crypto.getRandomValues(out);
          return out;
        },
      },
      hash: {
        async digest(data: Uint8Array): Promise<Uint8Array> {
          return sha256(data);
        },
        async mac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
          return hmac(sha256, key, data);
        },
        async verifyMac(
          key: Uint8Array,
          macBytes: Uint8Array,
          data: Uint8Array,
        ): Promise<boolean> {
          return constantTimeEqual(macBytes, hmac(sha256, key, data));
        },
      },
      kdf: {
        size: 32,
        async extract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array> {
          return hkdfExtract(
            sha256,
            ikm,
            salt.byteLength > 0 ? salt : undefined,
          );
        },
        async expand(
          prk: Uint8Array,
          info: Uint8Array,
          len: number,
        ): Promise<Uint8Array> {
          return hkdfExpand(sha256, prk, info, len);
        },
      },
      signature: {
        async keygen() {
          const signKey = ed25519.utils.randomSecretKey();
          const publicKey = ed25519.getPublicKey(signKey);
          return { signKey, publicKey };
        },
        async sign(signKey: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
          // Hỗ trợ cả khóa thô 32 byte lẫn PKCS#8 (48 byte có 32 byte seed ở cuối)
          const rawSeed =
            signKey.byteLength === 32
              ? signKey
              : signKey.slice(signKey.byteLength - 32);
          return ed25519.sign(message, rawSeed);
        },
        async verify(
          publicKey: Uint8Array,
          message: Uint8Array,
          signature: Uint8Array,
        ): Promise<boolean> {
          return ed25519.verify(signature, message, publicKey);
        },
      },
      hpke: {
        keyLength: 16,
        nonceLength: 12,
        async generateKeyPair() {
          const sk = x25519.utils.randomSecretKey();
          const pk = x25519.getPublicKey(sk);
          return {
            privateKey: wrapPrivateKey(sk),
            publicKey: wrapPublicKey(pk),
          };
        },
        async deriveKeyPair(ikm: Uint8Array) {
          const { privateKey, publicKey } = dhkemDeriveKeyPair(ikm);
          return {
            privateKey: wrapPrivateKey(privateKey),
            publicKey: wrapPublicKey(publicKey),
          };
        },
        async importPrivateKey(k: Uint8Array) {
          if (k.byteLength !== 32) {
            throw new Error(`Invalid X25519 private key length: ${k.byteLength}`);
          }
          return wrapPrivateKey(k);
        },
        async importPublicKey(k: Uint8Array) {
          if (k.byteLength !== 32) {
            throw new Error(`Invalid X25519 public key length: ${k.byteLength}`);
          }
          return wrapPublicKey(k);
        },
        async exportPublicKey(k: any): Promise<Uint8Array> {
          return new Uint8Array(unwrapRawKey(k, "public"));
        },
        async exportPrivateKey(k: any): Promise<Uint8Array> {
          return new Uint8Array(unwrapRawKey(k, "private"));
        },
        async encryptAead(
          key: Uint8Array,
          nonce: Uint8Array,
          aad: Uint8Array | undefined,
          plaintext: Uint8Array,
        ): Promise<Uint8Array> {
          return gcm(key, nonce, aad ?? EMPTY_BYTES).encrypt(plaintext);
        },
        async decryptAead(
          key: Uint8Array,
          nonce: Uint8Array,
          aad: Uint8Array | undefined,
          ciphertext: Uint8Array,
        ): Promise<Uint8Array> {
          return gcm(key, nonce, aad ?? EMPTY_BYTES).decrypt(ciphertext);
        },
        async seal(
          publicKey: any,
          plaintext: Uint8Array,
          info: Uint8Array,
          aad?: Uint8Array,
        ) {
          const pkR = unwrapRawKey(publicKey, "public");
          const { sharedSecret, enc } = dhkemEncap(pkR);
          const { key, baseNonce } = hpkeKeyScheduleBase(sharedSecret, info);
          const ct = gcm(key, baseNonce, aad ?? EMPTY_BYTES).encrypt(plaintext);
          return { ct, enc };
        },
        async open(
          privateKey: any,
          kemOutput: Uint8Array,
          ciphertext: Uint8Array,
          info: Uint8Array,
          aad?: Uint8Array,
        ): Promise<Uint8Array> {
          const skR = unwrapRawKey(privateKey, "private");
          const sharedSecret = dhkemDecap(kemOutput, skR);
          const { key, baseNonce } = hpkeKeyScheduleBase(sharedSecret, info);
          return gcm(key, baseNonce, aad ?? EMPTY_BYTES).decrypt(ciphertext);
        },
        async exportSecret(
          publicKey: any,
          exporterContext: Uint8Array,
          length: number,
          info: Uint8Array,
        ) {
          const pkR = unwrapRawKey(publicKey, "public");
          const { sharedSecret, enc } = dhkemEncap(pkR);
          const { exporterSecret } = hpkeKeyScheduleBase(sharedSecret, info);
          const secret = labeledExpand(
            exporterSecret,
            LABEL_SEC,
            exporterContext,
            length,
            HPKE_SUITE_ID,
          );
          return { enc, secret };
        },
        async importSecret(
          privateKey: any,
          exporterContext: Uint8Array,
          kemOutput: Uint8Array,
          length: number,
          info: Uint8Array,
        ): Promise<Uint8Array> {
          const skR = unwrapRawKey(privateKey, "private");
          const sharedSecret = dhkemDecap(kemOutput, skR);
          const { exporterSecret } = hpkeKeyScheduleBase(sharedSecret, info);
          return labeledExpand(
            exporterSecret,
            LABEL_SEC,
            exporterContext,
            length,
            HPKE_SUITE_ID,
          );
        },
      },
    };
  },
};

let nativeCurve25519SupportPromise: Promise<boolean> | null = null;

/**
 * Kiểm tra xem trình duyệt / Electron hiện tại có hỗ trợ cả Ed25519 và X25519 qua SubtleCrypto hay không.
 * (Chromium 120 / Electron 28 sẽ trả về false và tự động fallback sang nobleX25519Ed25519CryptoProvider.)
 */
export function supportsNativeCurve25519WebCrypto(): Promise<boolean> {
  if (nativeCurve25519SupportPromise) return nativeCurve25519SupportPromise;

  nativeCurve25519SupportPromise = (async () => {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return false;
    try {
      await subtle.generateKey("Ed25519", true, ["sign", "verify"]);
      await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
      return true;
    } catch {
      return false;
    }
  })();

  return nativeCurve25519SupportPromise;
}

