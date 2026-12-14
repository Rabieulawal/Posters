import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, slugifyTagName } from "../worker/posters";
import { detectImage, sanitizeFilename } from "../worker/images";
import {
  JwtError,
  decodeJwt,
  validateClaims,
  verifyJwtSignature,
} from "../worker/jwt";
import { signIdToken, testJwks } from "./helpers";

function jpegBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0);
  bytes[7] = (height >> 8) & 0xff;
  bytes[8] = height & 0xff;
  bytes[9] = (width >> 8) & 0xff;
  bytes[10] = width & 0xff;
  bytes[11] = 0x03;
  return bytes;
}

function webpBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(40);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x58], 12);
  bytes.set([10, 0, 0, 0], 16);
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

function pngBytes(width = 1024, height = 1536): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe("image validation", () => {
  it("detects PNG, JPEG and WebP by signature and reads dimensions", () => {
    expect(detectImage(pngBytes(1024, 1536))).toEqual({
      mime: "image/png",
      extension: "png",
      width: 1024,
      height: 1536,
    });
    expect(detectImage(jpegBytes(600, 900))).toEqual({
      mime: "image/jpeg",
      extension: "jpg",
      width: 600,
      height: 900,
    });
    expect(detectImage(webpBytes(800, 1200))).toEqual({
      mime: "image/webp",
      extension: "webp",
      width: 800,
      height: 1200,
    });
  });

  it("rejects text, HTML, SVG and truncated files", () => {
    const encoder = new TextEncoder();
    expect(detectImage(encoder.encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBeNull();
    expect(detectImage(encoder.encode("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(detectImage(encoder.encode("hello"))).toBeNull();
    expect(detectImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(
      detectImage(pngBytes(50_000, 50_000)),
    ).toBeNull();
  });

  it("sanitizes filenames and keeps the true extension", () => {
    expect(sanitizeFilename("../../evil name.png", "png")).toBe("evil name.png");
    expect(sanitizeFilename("My Poster!!.JPG", "jpg")).toBe("My Poster.jpg");
    expect(sanitizeFilename("...", "png")).toBe("poster.png");
    expect(sanitizeFilename("héllo.png", "webp")).toBe("hello.webp");
    expect(sanitizeFilename("a/b/c.png", "png")).toBe("c.png");
  });
});

describe("tags and cursors", () => {
  it("creates readable tag slugs", () => {
    expect(slugifyTagName("Boba Drops")).toBe("boba-drops");
    expect(slugifyTagName("  High Seas!  ")).toBe("high-seas");
    expect(slugifyTagName("Café Club")).toBe("cafe-club");
    expect(slugifyTagName("///")).toBe("");
    expect(slugifyTagName("Summer of Making 2026")).toBe("summer-of-making-2026");
  });

  it("round-trips pagination cursors and rejects junk", () => {
    const cursor = encodeCursor("2026-12-13T10:00:00.000Z", "abc-123");
    expect(decodeCursor(cursor)).toEqual({
      createdAt: "2026-12-13T10:00:00.000Z",
      id: "abc-123",
    });
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(encodeURIComponent("{}"))).toBeNull();
  });
});

describe("ID tokens", () => {
  const now = 1_800_000_000;
  const claims = {
    iss: "https://auth.hackclub.test",
    aud: "client_posters_test",
    sub: "ident!alice",
    name: "Alice",
    iat: now - 10,
    exp: now + 600,
    nonce: "nonce-value",
  };
  const rules = {
    issuer: "https://auth.hackclub.test",
    audience: "client_posters_test",
    nonce: "nonce-value",
    nowSeconds: now,
  };

  it("accepts a valid token and verifies its RS256 signature", async () => {
    const token = signIdToken(claims);
    const decoded = decodeJwt(token);
    expect(decoded.header.alg).toBe("RS256");
    expect(decoded.payload.sub).toBe("ident!alice");
    await expect(
      verifyJwtSignature(decoded, [testKey()]),
    ).resolves.toBeUndefined();
    expect(() => validateClaims(decoded.payload, rules)).not.toThrow();
  });

  it("rejects a tampered signature", async () => {
    const token = signIdToken(claims);
    const decoded = decodeJwt(token);
    const tampered = { ...decoded.payload, sub: "ident!mallory" };
    const parts = token.split(".");
    const forged = `${parts[0]}.${Buffer.from(JSON.stringify(tampered)).toString("base64url")}.${parts[2]}`;
    await expect(
      verifyJwtSignature(decodeJwt(forged), [testKey()]),
    ).rejects.toBeInstanceOf(JwtError);
  });

  it("rejects wrong issuer, audience, expiry and nonce", () => {
    expect(() => validateClaims(claims, { ...rules, issuer: "https://evil.test" })).toThrow();
    expect(() =>
      validateClaims(claims, { ...rules, audience: "other_client" }),
    ).toThrow();
    expect(() =>
      validateClaims({ ...claims, exp: now - 3600 }, rules),
    ).toThrow();
    expect(() =>
      validateClaims({ ...claims, nonce: "different" }, rules),
    ).toThrow();
    expect(() =>
      validateClaims({ ...claims, sub: "not-an-identity" }, rules),
    ).toThrow();
  });

  it("allows an absent nonce because HCA does not advertise it", () => {
    const withoutNonce = { ...claims };
    delete (withoutNonce as Partial<typeof claims>).nonce;
    expect(() => validateClaims(withoutNonce, rules)).not.toThrow();
  });
});

function testKey(): JsonWebKey {
  return testJwks.keys[0] as JsonWebKey;
}
