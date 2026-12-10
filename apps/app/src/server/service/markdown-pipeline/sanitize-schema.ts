import type * as HastUtilSanitize from 'hast-util-sanitize';

import type { PipelineOutput } from './plugin-set';

/**
 * Tags of the web renderer's allowlist that an output drops.
 *
 * The html output is opened by pdf-converter as a local file, where an
 * embedding element resolves what it references from the converter's position
 * (see request-policy.ts in apps/pdf-converter), and it shows nothing useful
 * in a PDF.
 */
const EXCLUDED_TAGS: Record<PipelineOutput, readonly string[]> = {
  html: ['iframe', 'video'],
  text: [],
};

/**
 * Build rehype-sanitize's schema for `output` from
 * services/renderer/recommended-whitelist.ts, so that the server pipeline
 * shares a single source of truth with the web renderer.
 */
export async function buildSanitizeSchema(
  output: PipelineOutput,
): Promise<HastUtilSanitize.Schema> {
  const { defaultSchema }: typeof HastUtilSanitize = await import(
    'hast-util-sanitize'
  );
  const { tagNames, attributes } = await import(
    '~/services/renderer/recommended-whitelist'
  );

  const excluded = new Set(EXCLUDED_TAGS[output]);
  return {
    ...defaultSchema,
    tagNames: tagNames.filter((tagName) => !excluded.has(tagName)),
    attributes: Object.fromEntries(
      Object.entries(attributes ?? {}).filter(([tag]) => !excluded.has(tag)),
    ),
  };
}
