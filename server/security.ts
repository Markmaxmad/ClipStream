import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]{1,128}$/;

export function assertSafeId(id: string, label = "id"): string {
  if (!SAFE_ID_RE.test(id)) {
    throw new Error(`Invalid ${label}`);
  }
  return id;
}

export function assertSafeFilename(name: string): string {
  if (!SAFE_FILENAME_RE.test(name) || name.includes("..")) {
    throw new Error("Invalid filename");
  }
  return name;
}

export function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error("Path escapes workspace boundary");
  }
  return resolvedTarget;
}

function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) {
      return true;
    }
    if (lower.startsWith("::ffff:")) {
      return isPrivateOrReservedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

/**
 * Port of OpenShorts ssrf_guard.py: blocks non-http(s) URLs, localhost,
 * loopback, link-local metadata (169.254.169.254), and RFC1918 private networks.
 */
export async function validatePublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("URL inválida");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Solo se permiten URLs http o https");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("Host local o interno no permitido");
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error("Dirección IP privada o reservada no permitida");
    }
    return parsed;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records.length) {
    throw new Error("No se pudo resolver el dominio");
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error("El dominio apunta a una IP privada no permitida");
    }
  }
  return parsed;
}

/**
 * External API Key middleware for /api/v1/* endpoints.
 * When EXTERNAL_API_KEY is set in the environment, requires matching Bearer or X-API-Key header.
 */
export function externalApiAuth(req: Request, res: Response, next: NextFunction): void {
  const configuredKey = process.env.EXTERNAL_API_KEY?.trim();
  if (!configuredKey) {
    next();
    return;
  }
  const authHeader = req.headers.authorization || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const headerKey = typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"].trim() : "";
  const supplied = bearer || headerKey;
  if (!supplied || supplied !== configuredKey) {
    res.status(401).json({ error: "Unauthorized: valid Bearer token or X-API-Key required" });
    return;
  }
  next();
}
