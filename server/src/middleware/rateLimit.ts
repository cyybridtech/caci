import { Request, Response, NextFunction } from 'express';

interface RateLimitOptions {
  windowMs: number;
  max: number;
  message: string;
  keyGenerator?: (req: Request) => string;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

/**
 * Lightweight, zero-dependency fixed-window rate limiter with standard headers.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const { windowMs, max, message, keyGenerator } = options;
  const buckets = new Map<string, RateLimitBucket>();

  // Periodically prune expired buckets to avoid unbounded memory growth
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, Math.max(windowMs, 60_000));
  if (cleanupTimer.unref) cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = keyGenerator ? keyGenerator(req) : req.ip || req.socket.remoteAddress || 'unknown';

    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;

    const remaining = Math.max(0, max - bucket.count);
    const resetSeconds = Math.ceil((bucket.resetAt - now) / 1000);

    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (bucket.count > max) {
      res.setHeader('Retry-After', String(resetSeconds));
      res.status(429).json({
        error: message,
        retryAfterSeconds: resetSeconds
      });
      return;
    }

    next();
  };
}

/**
 * Strict limiter for login attempts (15 attempts per 15 minutes per IP)
 */
export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many login attempts. Please wait a few minutes and try again.'
});

/**
 * Limiter for SMS/messaging endpoints (30 requests per 10 minutes per user/IP)
 */
export const messagingRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 30,
  message: 'Messaging rate limit reached. Please wait before sending more broadcasts.',
  keyGenerator: (req) => (req.user?.userId ? `user:${req.user.userId}` : req.ip || 'unknown')
});

/**
 * General API limiter (300 requests per minute per IP)
 */
export const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 300,
  message: 'Too many requests. Please slow down and try again shortly.'
});
