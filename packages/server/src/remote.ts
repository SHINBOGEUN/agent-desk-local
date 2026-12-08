// The dashboard on a phone, over Tailscale. A second listener on the PC's Tailscale address only (never 0.0.0.0),
// and only paired devices get in: the PC shows a one-time code, the phone enters it once and keeps a device cookie.
// A few things stay on the PC itself (folder browsing, the Telegram token, this pairing).

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import os from 'node:os';

export interface RemoteDevice { id: string; name: string; tokenHash: string; createdAt: string; lastSeen?: string }
export interface RemoteSettings { enabled: boolean; devices: RemoteDevice[] }

const CODE_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
export const DEVICE_COOKIE = 'ad_device';

/** The PC's Tailscale IPv4 address (100.64.0.0/10), or null when Tailscale is not up. */
export function tailscaleAddress(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string | null {
  const candidates: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const entry of list ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      const [a, b] = entry.address.split('.').map(Number);
      if (a === 100 && b! >= 64 && b! <= 127) candidates.push({ name, address: entry.address });
    }
  }
  return (candidates.find(entry => /tailscale/i.test(entry.name)) ?? candidates[0])?.address ?? null;
}

/** Host headers the remote listener answers to: its own address, or a Tailscale MagicDNS name, on its port. */
export function remoteHostOk(hostHeader: string | undefined, address: string, port: number): boolean {
  if (!hostHeader) return false;
  if (hostHeader === `${address}:${port}`) return true;
  const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net|[a-z0-9-]+):(\d+)$/i.exec(hostHeader);
  return !!match && Number(match[2]) === port;
}

const hash = (token: string): string => createHash('sha256').update(token).digest('hex');

export function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export class RemoteAccess {
  readonly #load: () => RemoteSettings;
  readonly #save: (settings: RemoteSettings) => void;
  #code: { code: string; expires: number; attempts: number } | null = null;
  #seenSaved = new Map<string, number>();

  constructor(options: { load: () => RemoteSettings; save: (settings: RemoteSettings) => void }) {
    this.#load = options.load;
    this.#save = options.save;
  }

  settings(): RemoteSettings { return this.#load(); }

  setEnabled(enabled: boolean): void { const settings = this.#load(); settings.enabled = enabled; if (!enabled) this.#code = null; this.#save(settings); }

  /** A fresh one-time code (8 characters, no look-alikes), good for 10 minutes or 5 wrong tries. */
  newCode(now = Date.now()): { code: string; expires: string } {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = randomBytes(8);
    const code = [...bytes].map(byte => alphabet[byte % alphabet.length]).join('');
    this.#code = { code, expires: now + CODE_TTL_MS, attempts: 0 };
    return { code, expires: new Date(this.#code.expires).toISOString() };
  }

  pending(now = Date.now()): { code: string; expires: string } | null {
    if (!this.#code || this.#code.expires < now) return null;
    return { code: this.#code.code, expires: new Date(this.#code.expires).toISOString() };
  }

  /** Pairs a device with the code; returns its token (kept only as a hash here) or why not. */
  pair(code: string, name: string, now = Date.now()): { ok: true; token: string; device: RemoteDevice } | { ok: false; error: string } {
    const current = this.#code;
    if (!current || current.expires < now) return { ok: false, error: 'no pairing code is open; make one on the PC' };
    const given = code.trim().toUpperCase().replace(/[\s-]/g, '');
    const ok = given.length === current.code.length && timingSafeEqual(Buffer.from(given), Buffer.from(current.code));
    if (!ok) {
      current.attempts++;
      if (current.attempts >= MAX_ATTEMPTS) this.#code = null;
      return { ok: false, error: current.attempts >= MAX_ATTEMPTS ? 'too many wrong codes; make a new one on the PC' : 'wrong code' };
    }
    this.#code = null;
    const token = randomBytes(32).toString('base64url');
    const device: RemoteDevice = { id: randomBytes(6).toString('hex'), name: name.trim().slice(0, 60) || 'phone', tokenHash: hash(token), createdAt: new Date(now).toISOString() };
    const settings = this.#load();
    settings.devices = [...settings.devices, device].slice(-10);
    this.#save(settings);
    return { ok: true, token, device };
  }

  /** The paired device a request's cookie belongs to. */
  device(cookieHeader: string | undefined, now = Date.now()): RemoteDevice | null {
    const token = cookieValue(cookieHeader, DEVICE_COOKIE);
    if (!token) return null;
    const wanted = Buffer.from(hash(token), 'hex');
    const settings = this.#load();
    const device = settings.devices.find(entry => { const have = Buffer.from(entry.tokenHash, 'hex'); return have.length === wanted.length && timingSafeEqual(have, wanted); }) ?? null;
    if (device && now - (this.#seenSaved.get(device.id) ?? 0) > 10 * 60_000) {
      // remember when it was last used, at most every 10 minutes
      this.#seenSaved.set(device.id, now);
      device.lastSeen = new Date(now).toISOString();
      this.#save(settings);
    }
    return device;
  }

  remove(id: string): void { const settings = this.#load(); settings.devices = settings.devices.filter(device => device.id !== id); this.#save(settings); }
}
