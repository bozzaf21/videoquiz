import type { NextFunction, Request, Response } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

declare global {
  namespace Express {
    interface Request {
      userId: string;
      userEmail?: string;
    }
  }
}

let cachedClient: SupabaseClient | null = null;

function getSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)?.trim();
  if (!url || !key) return null;
  if (!cachedClient) {
    cachedClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedClient;
}

export function isAuthEnabled(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() &&
      (process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.SUPABASE_ANON_KEY?.trim())
  );
}

export async function attachUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  if (!isAuthEnabled()) {
    req.userId = 'local';
    next();
    return;
  }

  req.userId = 'guest';
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    const client = getSupabaseAdmin();
    if (token && client) {
      try {
        const { data, error } = await client.auth.getUser(token);
        if (!error && data.user) {
          req.userId = data.user.id;
          req.userEmail = data.user.email ?? undefined;
        }
      } catch {
        // Invalid or expired token keeps guest status
      }
    }
  }

  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (isAuthEnabled() && req.userId === 'guest') {
    res.status(401).json({ error: 'Vui lòng đăng nhập để lưu dữ liệu.' });
    return;
  }
  next();
}
