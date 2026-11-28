import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { electron } from '@better-auth/electron';
import type { Pool } from 'pg';
import type { PlatformOptions } from './platform-policy.ts';

export const desktopScheme = 'cn.tingxu.lawyer';
export type Mail = { kind: 'verify' | 'reset'; to: string; url: string };
export interface Options {
  db: Pool;
  origin: string;
  secret: string;
  invited: ReadonlySet<string>;
  sendMail: (mail: Mail) => Promise<void>;
  diagnostic?: (entry: { requestId: string; route: string; status: number; ms: number }) => void;
  trustedProxy?: string;
  platform?: PlatformOptions;
}

export function createAuth(options: Options) {
  return betterAuth({
    baseURL: options.origin,
    secret: options.secret,
    database: options.db,
    trustedOrigins: [options.origin, desktopScheme + ':/'],
    plugins: [electron()],
    telemetry: { enabled: false },
    logger: { disabled: true },
    advanced: { ipAddress: { ipAddressHeaders: ['x-tingxu-client-ip'] } },
    rateLimit: {
      enabled: true,
      storage: 'database',
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/request-password-reset': { window: 60, max: 3 },
        '/send-verification-email': { window: 60, max: 3 }
      }
    },
    session: { cookieCache: { enabled: false } },
    emailAndPassword: {
      enabled: true, requireEmailVerification: true, revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => options.sendMail({ kind: 'reset', to: user.email, url })
    },
    emailVerification: {
      sendOnSignUp: true, sendOnSignIn: true,
      sendVerificationEmail: async ({ user, url }) => options.sendMail({ kind: 'verify', to: user.email, url })
    },
    user: {
      additionalFields: { accountStatus: { type: 'string', defaultValue: 'active', input: false, returned: false } }
    },
    databaseHooks: {
      user: { create: { before: async user => {
        if (!options.invited.has(user.email.trim().toLowerCase())) {
          throw new APIError('FORBIDDEN', { message: '需要使用获邀邮箱注册' });
        }
      } } },
      session: { create: { before: async session => {
        const check = await options.db.query('SELECT "accountStatus" FROM "user" WHERE id = $1', [session.userId]);
        if (check.rows[0]?.accountStatus !== 'active') {
          throw new APIError('FORBIDDEN', { message: '当前账号已停用' });
        }
      } } }
    }
  });
}
