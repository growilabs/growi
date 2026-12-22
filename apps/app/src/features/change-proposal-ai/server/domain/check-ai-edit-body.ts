export const SHRINK_REJECT_RATIO = 0.5;
export const SHRINK_CHECK_MIN_BASE_CHARS = 400;

export type AiEditBodyRejection =
  | {
      readonly code: 'shrinks-too-much';
      readonly baseChars: number;
      readonly resultChars: number;
    }
  | { readonly code: 'empty-result' };

// base is the line-ending-normalized base body; the empty check runs before the shrink check
export const checkAiEditBody = ({
  base,
  result,
}: {
  readonly base: string;
  readonly result: string;
}): AiEditBodyRejection | null => {
  if (result.length === 0) return { code: 'empty-result' };

  const baseChars = base.length;
  if (
    baseChars >= SHRINK_CHECK_MIN_BASE_CHARS &&
    result.length < baseChars * SHRINK_REJECT_RATIO
  ) {
    return {
      code: 'shrinks-too-much',
      baseChars,
      resultChars: result.length,
    };
  }

  return null;
};
