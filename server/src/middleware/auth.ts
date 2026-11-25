import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

export type UserRole = 'ADMIN' | 'CELL_LEADER' | 'MEDIA_TEAM' | 'FINANCE' | 'DEVELOPER';
export type CellGroup = 'JOY' | 'FAITH' | 'HOPE' | 'LOVE';

export interface AuthUser {
  userId: string;
  username: string;
  role: UserRole;
  cell?: CellGroup;
}

// Extend Express Request to include auth user
declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      console.warn('[Security] JWT_SECRET is not set in production; using fallback secret. Set JWT_SECRET in Vercel Environment Variables.');
    }
    return 'fallback-secret';
  }
  return secret;
}

const JWT_SECRET = getJwtSecret();

/**
 * requireAuth — validates JWT and attaches decoded user to req.user
 */
export const requireAuth = (req: Request, res: Response, next: NextFunction): void => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: No token provided' });
    return;
  }
  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthUser;
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
  }
};

/**
 * requireRole — restricts route to specific roles (used after requireAuth)
 * Developer role automatically has universal super-access to all routes.
 */
export const requireRole = (...roles: UserRole[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(403).json({ error: 'Forbidden: Insufficient permissions' });
      return;
    }
    if (req.user.role === 'DEVELOPER' || roles.includes(req.user.role)) {
      next();
      return;
    }
    res.status(403).json({ error: 'Forbidden: Insufficient permissions' });
  };
};

