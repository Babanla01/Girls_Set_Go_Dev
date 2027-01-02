/**
 * env.validation.ts
 * ---------------------------------------------------------------------------
 * Checks every environment variable when the app starts.
 *
 * Plain-English purpose: if a setting is missing or malformed (for example no
 * database address), the app REFUSES to start and tells you exactly what is
 * wrong. That is far better than a confusing crash hours later.
 *
 * Uses "zod", a small library that describes what valid data looks like.
 */
import { z } from 'zod';

/** Turns "a, b ,c" into ["a","b","c"]; empty text becomes an empty list. */
const commaList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );

/** Optional text: leaving it blank in ".env" counts as "not set". */
const optionalText = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim() === '' ? undefined : value.trim()));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // z.coerce.number turns the text "4000" from the environment into the number 4000.
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),

  APP_URL: z.string().url(),

  CORS_ORIGINS: commaList,

  DATABASE_URL: z
    .string()
    .refine((value) => /^postgres(ql)?:\/\//.test(value), {
      message: 'must start with postgresql://',
    }),

  REDIS_URL: z
    .string()
    .refine((value) => /^rediss?:\/\//.test(value), {
      message: 'must start with redis:// or rediss://',
    }),

  // 32+ characters so the signing key cannot be guessed by brute force.
  SESSION_SECRET: z.string().min(32, 'must be at least 32 characters long'),

  // Secret used to sign temporary file-download links (see signed-url.service.ts).
  // Kept SEPARATE from SESSION_SECRET on purpose: if one key ever leaks, the other
  // area (logins vs. file links) is still safe. Same 32+ character rule.
  FILES_SIGNING_SECRET: z.string().min(32, 'must be at least 32 characters long'),

  // Feature switch: lets people apply to become instructors through a public
  // form. OFF by default. Accounts are still always created by an admin.
  INSTRUCTOR_APPLICATIONS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),

  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .default('info'),

  // Where uploaded files (students' submissions) are kept on disk. In PRODUCTION this must be a
  // persistent folder or volume that survives a redeploy, or uploaded files are lost.
  STORAGE_DIR: z.string().min(1).default('./storage'),

  /**
   * Virus scanning of EVERY upload (students and staff) by ClamAV.
   *   off       no scanning - development only (the app refuses to start in production with this)
   *   optional  scan; if the scanner is unreachable, let the file through (with a warning)
   *   required  scan; if the scanner is unreachable or too slow, refuse the upload
   */
  UPLOAD_SCAN_MODE: z.enum(['off', 'optional', 'required']).default('off'),
  CLAMAV_HOST: z.string().trim().min(1).default('127.0.0.1'),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  /** The most time one scan may take (large videos need longer). */
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600000).default(120000),

  // --- Real email sending (all optional: with no SMTP_HOST, emails just stay in
  // the outbox and, in development, their links are printed in the terminal). ---
  SMTP_HOST: optionalText,
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  // "true" for providers that use a secure connection from the start (usually port 465).
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  SMTP_USER: optionalText,
  SMTP_PASSWORD: optionalText,
  // The "From" of every email, e.g.  Girls Set Go <no-reply@yourdomain.org>
  MAIL_FROM: optionalText,

  // --- WEB: website refresh (optional). When an admin publishes a page, the API tells the
  // public website to refresh it. Give both settings, or neither. ---
  FRONTEND_REVALIDATE_URL: optionalText.refine((value) => value === undefined || /^https?:\/\//.test(value), {
    message: 'must start with http:// or https://',
  }),
  FRONTEND_REVALIDATE_SECRET: optionalText.refine((value) => value === undefined || value.length >= 16, {
    message: 'must be at least 16 characters long',
  }),

  // --- WEB: shop payments. All secrets live HERE, never in the database or the code. ---
  // "mock" = a pretend provider for development and tests (it can NEVER take payments in production).
  // "stripe" = Stripe. A future provider (for example Paystack) is added the same way.
  PAYMENT_PROVIDER: z.enum(['mock', 'stripe']).default('mock'),
  // Stripe secret key (sk_test_... while testing). Required when PAYMENT_PROVIDER=stripe.
  STRIPE_SECRET_KEY: optionalText.refine((value) => value === undefined || /^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(value), {
    message: 'must look like sk_test_... (or sk_live_... when going live)',
  }),
  // The signing secret of the webhook endpoint (whsec_...). Required when PAYMENT_PROVIDER=stripe.
  STRIPE_WEBHOOK_SECRET: optionalText.refine((value) => value === undefined || /^whsec_[A-Za-z0-9]+$/.test(value), {
    message: 'must look like whsec_...',
  }),
  // The go-live switch. A LIVE Stripe key is refused unless this is "true", so real money can never move by accident.
  PAYMENTS_GO_LIVE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

/** The validated, correctly-typed settings object used across the app. */
export type Env = z.infer<typeof envSchema>;

/**
 * Called once by the config module at startup.
 * Returns clean settings, or throws one readable error listing every problem.
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);

  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }

  // Extra production safety: never run production with an obviously unsafe secret.
  // Both secrets are checked, so a copied ".env.example" can never reach production.
  if (result.data.NODE_ENV === 'production') {
    const secrets = {
      SESSION_SECRET: result.data.SESSION_SECRET,
      FILES_SIGNING_SECRET: result.data.FILES_SIGNING_SECRET,
    };
    for (const [name, value] of Object.entries(secrets)) {
      if (value.toLowerCase().includes('replace-me')) {
        throw new Error(
          `Invalid environment configuration:\n  - ${name}: still contains the example placeholder`,
        );
      }
    }

    // Reusing one key for two jobs defeats the point of having two.
    if (result.data.SESSION_SECRET === result.data.FILES_SIGNING_SECRET) {
      throw new Error(
        'Invalid environment configuration:\n  - FILES_SIGNING_SECRET: must be different from SESSION_SECRET',
      );
    }

    // In production every upload must be scanned, and an unscanned file must never slip through.
    if (result.data.UPLOAD_SCAN_MODE !== 'required') {
      throw new Error(
        'Invalid environment configuration:\n  - UPLOAD_SCAN_MODE: must be "required" in production, so every upload is scanned for viruses',
      );
    }
  }

  // Mail settings must be complete, or the email sender would fail later in a confusing way.
  const { SMTP_HOST, MAIL_FROM, SMTP_USER, SMTP_PASSWORD } = result.data;
  if (SMTP_HOST && !MAIL_FROM) {
    throw new Error('Invalid environment configuration:\n  - MAIL_FROM: required when SMTP_HOST is set');
  }
  if (Boolean(SMTP_USER) !== Boolean(SMTP_PASSWORD)) {
    throw new Error(
      'Invalid environment configuration:\n  - SMTP_USER and SMTP_PASSWORD: give both, or neither',
    );
  }

  // The website refresh needs both its address and its secret.
  if (Boolean(result.data.FRONTEND_REVALIDATE_URL) !== Boolean(result.data.FRONTEND_REVALIDATE_SECRET)) {
    throw new Error(
      'Invalid environment configuration:\n  - FRONTEND_REVALIDATE_URL and FRONTEND_REVALIDATE_SECRET: give both, or neither',
    );
  }

  // Shop payments: Stripe needs both of its secrets, and a LIVE key needs the explicit go-live switch.
  const { PAYMENT_PROVIDER, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, PAYMENTS_GO_LIVE } = result.data;
  if (PAYMENT_PROVIDER === 'stripe') {
    if (!STRIPE_SECRET_KEY || !STRIPE_WEBHOOK_SECRET) {
      throw new Error(
        'Invalid environment configuration:\n  - STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET: both are required when PAYMENT_PROVIDER=stripe',
      );
    }
    if (/_live_/.test(STRIPE_SECRET_KEY) && !PAYMENTS_GO_LIVE) {
      throw new Error(
        'Invalid environment configuration:\n  - STRIPE_SECRET_KEY: this is a LIVE key, but PAYMENTS_GO_LIVE is not "true". Use a test key (sk_test_...) until you are ready to take real payments.',
      );
    }
  }

  return result.data;
}