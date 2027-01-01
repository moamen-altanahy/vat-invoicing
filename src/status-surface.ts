// The payload behind the nine-section status page at /status.
//
// The page (ops/status.html) draws nine production items and refuses to show one without a number
// or a link behind it. This module answers the single request it makes: the CI record, the checks
// this request just ran, and the axes recorded in docs/axes.json. A missing input stays absent.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { App, Req, Res } from 'express';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_MS = 60_000;
let cached: { at: number; data: Record<string, unknown>; source: string } | null = null;

function readJson(rel: string, fallback: unknown): any {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  } catch {
    return fallback;
  }
}

function numbersUrl(): string | null {
  const sections = readJson('status-sections.json', {});
  const url = sections && sections.numbersUrl;
  return typeof url === 'string' && url.startsWith('http') ? url : null;
}

async function numbers(statusFile: string): Promise<{ data: Record<string, unknown>; source: string }> {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached;
  const url = numbersUrl();
  if (url) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2000);
      const r = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (r.ok) {
        const parsed = await r.json();
        const body = parsed && parsed.ci && parsed.ci.tests ? parsed.ci : parsed;
        if (body && body.tests) {
          cached = { at: now, data: body, source: 'live' };
          return cached;
        }
      }
    } catch {
      /* offline or slow: the baked copy still answers */
    }
  }
  const baked = readJson(statusFile, { generated: false });
  const body = baked && baked.ci && baked.ci.tests ? baked.ci : baked;
  cached = { at: now, data: body || { generated: false }, source: 'baked' };
  return cached;
}

// The page prints numbers as they arrive, so round the floats here: 91.53000000000002 reads badly.
function rounded(block: unknown): unknown {
  if (!block || typeof block !== 'object') return block;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(block as Record<string, unknown>)) {
    out[k] = typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 10) / 10 : v;
  }
  return out;
}

export function installStatusApi(
  app: App,
  opts: { appName?: string; dbCheck?: () => Promise<unknown>; statusFile?: string } = {},
): void {
  const statusFile = opts.statusFile || 'status.json';
  const appName = opts.appName || 'app';

  app.get('/api/status', async (_req: Req, res: Res) => {
    const started = process.hrtime.bigint();
    const live: Record<string, unknown> = {
      checkedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
      status: 'ok',
      checks: {},
      commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
    };
    if (opts.dbCheck) {
      try {
        await opts.dbCheck();
        const ms = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
        (live.checks as Record<string, unknown>).db = { ok: true, ms };
      } catch (e) {
        live.status = 'degraded';
        (live.checks as Record<string, unknown>).db = {
          ok: false,
          error: String((e as Error)?.message || e).slice(0, 200),
        };
      }
    }
    const { data, source } = await numbers(statusFile);
    const ci = { ...(data as Record<string, unknown>) };
    for (const group of ['coverage', 'load', 'tests']) ci[group] = rounded(ci[group]);
    res.set('Cache-Control', 'no-store');
    res.status(200).json({
      app: appName,
      build: { commit: process.env.VERCEL_GIT_COMMIT_SHA || null },
      ci,
      numbersSource: source,
      live,
      axes: readJson('docs/axes.json', {}),
      whatsNew: Array.isArray((ci as any).whatsNew) ? (ci as any).whatsNew.slice(0, 12) : [],
    });
  });
}
