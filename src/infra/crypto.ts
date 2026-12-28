/**
 * Part 4 of the spec, on WebCrypto only.
 *
 *   passphrase ──PBKDF2──► KEK ──wraps──► DEK (encrypts every record)
 *                              └─wraps──► index key (HMAC, hides phone numbers and links between records)
 *
 * Unwrapped keys are non-extractable and live in memory only. The two moments a key is extractable (creating a
 * vault, changing the passphrase) are inside this file and last for one wrap call.
 */

/** Version of the record envelope. Part of the authenticated data, so it can't be changed on disk. */
export const FORMAT_VERSION = 1
export const KDF_ITERATIONS = 600_000
export const MIN_PASSPHRASE = 12
/** §4.2 */
export const AUDIO_CHUNK_BYTES = 1024 * 1024

type Bytes = Uint8Array<ArrayBuffer>

export type Wrapped = { iv: string; ct: string }

/** Everything needed to unlock, and nothing secret. Kept in the `meta` store and at the top of every backup. */
export type VaultHeader = {
  version: 1
  vaultId: string
  createdAt: string
  salt: string
  iterations: number
  wrappedDEK: Wrapped
  wrappedIndexKey: Wrapped
}

export type VaultKeys = { dek: CryptoKey; indexKey: CryptoKey }

export type Sealed = { v: number; iv: Bytes; ct: ArrayBuffer }

const utf8 = new TextEncoder()
const fromUtf8 = new TextDecoder("utf-8", { fatal: true })

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length))
}

export function toBase64(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let out = ""
  for (let i = 0; i < view.length; i += 0x8000) out += String.fromCharCode(...view.subarray(i, i + 0x8000))
  return btoa(out)
}

export function fromBase64(text: string): Bytes {
  const raw = atob(text)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

export async function sha256Hex(data: Uint8Array<ArrayBuffer> | ArrayBuffer | string): Promise<string> {
  const bytes = typeof data === "string" ? utf8.encode(data) : data
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("")
}

// ---------------------------------------------------------------- Keys

async function deriveKek(passphrase: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  // NFKC so the same characters typed on another keyboard or phone give the same key.
  const material = await crypto.subtle.importKey("raw", utf8.encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"])
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  )
}

type KeyRole = "dek" | "index"

const keyAad = (vaultId: string, role: KeyRole) => utf8.encode(`relay-key|${vaultId}|${role}|${FORMAT_VERSION}`)

async function wrap(key: CryptoKey, kek: CryptoKey, vaultId: string, role: KeyRole): Promise<Wrapped> {
  const iv = randomBytes(12)
  const ct = await crypto.subtle.wrapKey("raw", key, kek, { name: "AES-GCM", iv, additionalData: keyAad(vaultId, role) })
  return { iv: toBase64(iv), ct: toBase64(ct) }
}

function unwrap(wrapped: Wrapped, kek: CryptoKey, vaultId: string, role: KeyRole, extractable: boolean): Promise<CryptoKey> {
  return crypto.subtle.unwrapKey(
    "raw",
    fromBase64(wrapped.ct),
    kek,
    { name: "AES-GCM", iv: fromBase64(wrapped.iv), additionalData: keyAad(vaultId, role) },
    role === "dek" ? { name: "AES-GCM", length: 256 } : { name: "HMAC", hash: "SHA-256", length: 256 },
    extractable,
    role === "dek" ? ["encrypt", "decrypt"] : ["sign"],
  )
}

export async function createVaultKeys(
  passphrase: string,
  meta: { vaultId: string; createdAt: string; iterations?: number },
): Promise<{ header: VaultHeader; keys: VaultKeys }> {
  const salt = randomBytes(16)
  const iterations = meta.iterations ?? KDF_ITERATIONS
  const kek = await deriveKek(passphrase, salt, iterations)
  const dek = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"])
  const indexKey = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256", length: 256 }, true, ["sign"])
  const header: VaultHeader = {
    version: 1,
    vaultId: meta.vaultId,
    createdAt: meta.createdAt,
    salt: toBase64(salt),
    iterations,
    wrappedDEK: await wrap(dek, kek, meta.vaultId, "dek"),
    wrappedIndexKey: await wrap(indexKey, kek, meta.vaultId, "index"),
  }
  return { header, keys: await unwrapBoth(header, kek) }
}

/** The everyday copies: non-extractable, so nothing running in the page can read the raw keys out. */
async function unwrapBoth(header: VaultHeader, kek: CryptoKey): Promise<VaultKeys> {
  const [dek, indexKey] = await Promise.all([
    unwrap(header.wrappedDEK, kek, header.vaultId, "dek", false),
    unwrap(header.wrappedIndexKey, kek, header.vaultId, "index", false),
  ])
  return { dek, indexKey }
}

/** Throws on a wrong passphrase or a damaged header. The two can't be told apart, on purpose. */
export async function openVaultKeys(header: VaultHeader, passphrase: string): Promise<VaultKeys> {
  return unwrapBoth(header, await deriveKek(passphrase, fromBase64(header.salt), header.iterations))
}

/**
 * Re-wraps the same two keys under a new passphrase, so no record is touched. A key that can be re-wrapped has to be
 * extractable, and the ones in memory never are: that is why this needs the current passphrase again.
 */
export async function rewrapVaultKeys(header: VaultHeader, current: string, next: string): Promise<VaultHeader> {
  const oldKek = await deriveKek(current, fromBase64(header.salt), header.iterations)
  const dek = await unwrap(header.wrappedDEK, oldKek, header.vaultId, "dek", true)
  const indexKey = await unwrap(header.wrappedIndexKey, oldKek, header.vaultId, "index", true)
  const salt = randomBytes(16)
  const iterations = Math.max(header.iterations, KDF_ITERATIONS)
  const kek = await deriveKek(next, salt, iterations)
  return {
    ...header,
    salt: toBase64(salt),
    iterations,
    wrappedDEK: await wrap(dek, kek, header.vaultId, "dek"),
    wrappedIndexKey: await wrap(indexKey, kek, header.vaultId, "index"),
  }
}

// ---------------------------------------------------------------- Records

/** Binds a ciphertext to its place, so records can't be swapped (§4.2). */
const recordAad = (store: string, id: string, chunk?: number) =>
  utf8.encode(chunk === undefined ? `${store}|${id}|${FORMAT_VERSION}` : `${store}|${id}|${FORMAT_VERSION}|${chunk}`)

export async function sealBytes(dek: CryptoKey, store: string, id: string, data: Bytes, chunk?: number): Promise<Sealed> {
  const iv = randomBytes(12)
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: recordAad(store, id, chunk) }, dek, data)
  return { v: FORMAT_VERSION, iv, ct }
}

export function openBytes(dek: CryptoKey, store: string, id: string, sealed: Sealed, chunk?: number): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv, additionalData: recordAad(store, id, chunk) }, dek, sealed.ct)
}

export const sealJson = (dek: CryptoKey, store: string, id: string, value: unknown) =>
  sealBytes(dek, store, id, utf8.encode(JSON.stringify(value)))

export async function openJson<T>(dek: CryptoKey, store: string, id: string, sealed: Sealed): Promise<T> {
  return JSON.parse(fromUtf8.decode(await openBytes(dek, store, id, sealed))) as T
}

/**
 * §4.3: the same value under the same field always gives the same code, and the code can't be turned back.
 * The field name is mixed in so a learner ID in `calls` and in `plans` don't give the same code.
 */
export async function blind(indexKey: CryptoKey, field: string, value: string): Promise<string> {
  return toBase64(await crypto.subtle.sign("HMAC", indexKey, utf8.encode(`${field}|${value}`)))
}
