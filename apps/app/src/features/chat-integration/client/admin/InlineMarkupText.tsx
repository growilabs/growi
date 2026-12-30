import type { JSX } from 'react';

/**
 * Renders an i18n string that carries inline markup (`<code>`). Only for
 * strings from the locale files; an interpolated value must be a constant,
 * because the markup is not escaped.
 */
export const InlineMarkupText = ({
  text,
  className,
}: {
  text: string;
  className?: string;
}): JSX.Element => (
  <span
    className={className}
    // biome-ignore lint/security/noDangerouslySetInnerHtml: includes markup from i18n strings
    dangerouslySetInnerHTML={{ __html: text }}
  />
);
