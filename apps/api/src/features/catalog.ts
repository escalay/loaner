/**
 * The features an owner can switch off, by keys that never change: the same name in the database, in `FEATURES_OFF`
 * and in a flag service. A rename keeps the old key in `renamedFrom`. `kit feature <name> --switch` adds one here.
 * Leave out what the app cannot work without (sign-in, its main data): only additive features belong here.
 *
 * @example
 * digest: { title: 'Daily digest', description: 'One mail a day with what changed.', needs: ['sending'], default: false },
 * audit: { title: 'Audit export', description: 'Every change as a file.', requires: 'enterprise' },
 */
import { defineFeatures } from '../kit/index.js'

export const CATALOG = defineFeatures({
  webhooks: { title: 'Webhooks', description: 'Events posted to URLs outside, signed and retried.' },
  'usage-report': {
    title: 'Usage report',
    description: 'One anonymous report a day to Loaner’s makers: counts in ranges, never names (docs/telemetry.md).',
  },
  artifacts: {
    title: 'Artifacts',
    description:
      'Pages online at a URL of their own the moment they are published, their people and data, and the databases of deployed apps.',
  },
  // kit:catalog
})

export type FeatureKey = keyof typeof CATALOG
