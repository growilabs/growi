export const splitFileName = (
  originalName: string,
): { stem: string; ext: string } => {
  const dotIndex = originalName.lastIndexOf('.');
  // A leading dot (".gitignore") or a trailing dot is not an extension separator.
  if (dotIndex <= 0 || dotIndex === originalName.length - 1) {
    return { stem: originalName, ext: '' };
  }
  return {
    stem: originalName.slice(0, dotIndex),
    ext: originalName.slice(dotIndex),
  };
};
