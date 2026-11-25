import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import compression from 'compression';
import dotenv from 'dotenv';
import { memberRouter } from './routes/memberRoutes.js';
import { departmentRouter } from './routes/departmentRoutes.js';
import { sessionRouter } from './routes/sessionRoutes.js';
import { attendanceRouter } from './routes/attendanceRoutes.js';
import { financeRouter } from './routes/financeRoutes.js';
import { messageRouter } from './routes/messageRoutes.js';
import { syncRouter } from './routes/syncRoutes.js';
import { celebrationRouter } from './routes/celebrationRoutes.js';
import { campaignRouter } from './routes/campaignRoutes.js';
import { authRouter } from './routes/authRoutes.js';
import { userRouter } from './routes/userRoutes.js';
import { expenseRouter } from './routes/expenseRoutes.js';
import { prisma } from './db.js';
import { apiRateLimiter, authRateLimiter, messagingRateLimiter } from './middleware/rateLimit.js';

dotenv.config();

const app = express();

// Respect reverse proxy headers (Railway, Vercel, Cloudflare) for accurate rate-limit IPs
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Basic security headers
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Gzip compress all responses — reduces payload size ~70%
app.use(compression());

// Tighten CORS via ALLOWED_ORIGINS env var (comma-separated), with safe dev/migration fallback
const configuredOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

if (process.env.NODE_ENV === 'production' && configuredOrigins.length === 0) {
  console.warn('[Security] ALLOWED_ORIGINS is not set; CORS currently allows all origins. Set ALLOWED_ORIGINS in production.');
}

app.use(cors({
  origin: (origin, callback) => {
    // Allow non-browser / same-origin requests (no Origin header)
    if (!origin) return callback(null, true);
    if (configuredOrigins.length === 0) return callback(null, true);
    if (configuredOrigins.includes(origin)) return callback(null, true);
    return callback(new Error(`Origin ${origin} not allowed by CORS policy`));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 86400,
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Apply general API rate limiter
app.use('/api', apiRateLimiter);

// Basic health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    time: new Date().toISOString(),
    system: 'CACI Church Management System',
    db: process.env.DATABASE_URL ? 'TiDB Cloud connected' : 'No DB URL',
  });
});

// Deep DB health check — actually pings TiDB and surfaces the real error
app.get('/api/health/db', async (_req: Request, res: Response) => {
  try {
    const memberCount = await prisma.member.count();
    const deptCount = await prisma.department.count();
    res.json({
      status: 'ok',
      members: memberCount,
      departments: deptCount,
      db: 'TiDB query successful',
    });
  } catch (err: any) {
    console.error('[DB Health Check] Error:', err);
    res.status(500).json({
      status: 'error',
      message: err.message,
      code: err.code,
      meta: err.meta,
    });
  }
});

// Mount Routes (with targeted rate limiters on sensitive endpoints)
app.use('/api/auth/login', authRateLimiter);
app.use('/api/auth', authRouter);
app.use('/api/users', userRouter);
app.use('/api/members', memberRouter);
app.use('/api/departments', departmentRouter);
app.use('/api/sessions', sessionRouter);
app.use('/api/attendance', attendanceRouter);
app.use('/api/finances', financeRouter);
app.use('/api/messages', messagingRateLimiter, messageRouter);
app.use('/api/sync', syncRouter);
app.use('/api/celebrations', celebrationRouter);
app.use('/api/campaigns', campaignRouter);
app.use('/api/expenses', expenseRouter);

export default app;
