import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export type UserRole = 'fan' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

/** Hashes a plaintext password using per-password random salt and scrypt. */
export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt}:${derivedKey.toString('hex')}`);
    });
  });
}

/** Verifies a plaintext password against a stored `salt:hash` string in constant time. */
export function verifyPassword(password: string, stored: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const [salt, keyHex] = stored.split(':');
    if (!salt || !keyHex) return resolve(false);
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      const keyBuf = Buffer.from(keyHex, 'hex');
      if (keyBuf.length !== derivedKey.length) return resolve(false);
      resolve(crypto.timingSafeEqual(keyBuf, derivedKey));
    });
  });
}

/** Signs a 7-day JWT containing user identity and role claims. */
export function signToken(user: AuthUser, secret: string): string {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: user.role },
    secret,
    { expiresIn: '7d' }
  );
}

/** Verifies a JWT and extracts the typed AuthUser claims. */
export function verifyToken(token: string, secret: string): AuthUser {
  const payload = jwt.verify(token, secret);
  if (typeof payload === 'string' || !payload.sub || !payload.email || !payload.name) {
    throw new Error('Invalid token payload');
  }
  return {
    id: String(payload.sub),
    email: String(payload.email),
    name: String(payload.name),
    role: payload.role === 'admin' ? 'admin' : 'fan',
  };
}
