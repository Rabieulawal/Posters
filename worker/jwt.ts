import { base64UrlToString, base64UrlToBytes, timingSafeEqual } from "./crypto";

export class JwtError extends Error {
  readonly reason: string;

  constructor(reason: string, message = "The identity token is not valid.") {
    super(message);
    this.name = "JwtError";
    this.reason = reason;
  }
}

export interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Uint8Array<ArrayBuffer>;
}

export function decodeJwt(token: string): DecodedJwt {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    throw new JwtError("malformed", "The identity token is not a JWT.");
  }
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(base64UrlToString(parts[0]));
    payload = JSON.parse(base64UrlToString(parts[1]));
  } catch {
    throw new JwtError("malformed", "The identity token could not be decoded.");
  }
  if (!header || typeof header !== "object" || Array.isArray(header)) {
    throw new JwtError("malformed");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new JwtError("malformed");
  }
  return {
    header: header as Record<string, unknown>,
    payload: payload as Record<string, unknown>,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: base64UrlToBytes(parts[2]),
  };
}

function isRsaKey(key: unknown): key is JsonWebKey {
  if (!key || typeof key !== "object") return false;
  const candidate = key as Record<string, unknown>;
  return (
    candidate.kty === "RSA" &&
    typeof candidate.n === "string" &&
    typeof candidate.e === "string"
  );
}

export function selectSigningKey(
  keys: unknown[],
  kid: string | undefined,
): JsonWebKey | null {
  const rsaKeys = keys.filter(isRsaKey);
  if (kid) {
    const match = rsaKeys.find((key) => (key as JsonWebKey & { kid?: string }).kid === kid);
    return match ?? null;
  }
  return rsaKeys.length === 1 ? rsaKeys[0] : null;
}

export async function verifyJwtSignature(
  decoded: DecodedJwt,
  keys: unknown[],
): Promise<void> {
  if (decoded.header.alg !== "RS256") {
    throw new JwtError("unsupported_alg", "The identity token uses an unsupported algorithm.");
  }
  const kid = typeof decoded.header.kid === "string" ? decoded.header.kid : undefined;
  const jwk = selectSigningKey(keys, kid);
  if (!jwk) throw new JwtError("unknown_key", "The identity token signing key is not known.");

  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
  } catch {
    throw new JwtError("unknown_key", "The identity token signing key is not usable.");
  }

  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    decoded.signature,
    new TextEncoder().encode(decoded.signingInput),
  );
  if (!valid) {
    throw new JwtError("bad_signature", "The identity token signature is not valid.");
  }
}

export interface ClaimRules {
  issuer: string;
  audience: string;
  nonce?: string;
  nowSeconds?: number;
  clockToleranceSeconds?: number;
}

/** Validate the claims that matter for sign-in. Throws JwtError on failure. */
export function validateClaims(
  payload: Record<string, unknown>,
  rules: ClaimRules,
): void {
  const now = rules.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = rules.clockToleranceSeconds ?? 60;

  if (typeof payload.iss !== "string" || payload.iss !== rules.issuer) {
    throw new JwtError("issuer", "The identity token was issued by an unexpected provider.");
  }

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(rules.audience)) {
    throw new JwtError("audience", "The identity token is for a different application.");
  }

  if (typeof payload.exp !== "number" || payload.exp < now - tolerance) {
    throw new JwtError("expired", "The identity token has expired.");
  }
  if (typeof payload.iat !== "number" || payload.iat > now + tolerance) {
    throw new JwtError("issued_in_future", "The identity token has an invalid issue time.");
  }
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== "number" || payload.nbf > now + tolerance) {
      throw new JwtError("not_yet_valid", "The identity token is not valid yet.");
    }
  }

  // Hack Club Auth does not list nonce in claims_supported, but sends it when
  // asked. If it is present it must match; if it is absent we cannot check it.
  if (rules.nonce !== undefined && payload.nonce !== undefined) {
    if (
      typeof payload.nonce !== "string" ||
      !timingSafeEqual(payload.nonce, rules.nonce)
    ) {
      throw new JwtError("nonce", "The identity token does not match this sign-in.");
    }
  }

  if (typeof payload.sub !== "string" || !/^ident![\w-]{1,128}$/.test(payload.sub)) {
    throw new JwtError("subject", "The identity token has no Hack Club identity id.");
  }
}

export function jwtErrorMessage(error: unknown): string {
  return error instanceof JwtError ? error.reason : "unknown";
}
