import { z } from 'zod';

// No `new Function` in zod: its faster mode builds validators from strings, which the Content-Security-Policy
// (gateway/csp-policy.conf, no 'unsafe-eval') refuses in production and reports in dev. Imported first in main.tsx,
// since zod reads this when each schema is created.
z.config({ jitless: true });
