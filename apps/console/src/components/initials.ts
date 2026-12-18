/** Up to two initials from a name or email, for an avatar square (D-2287, D-3135). */
export function initials(name: string): string {
  const words = name
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter((w) => w !== '');
  return (
    words
      .slice(0, 2)
      // Array.from splits by code point, so an emoji or astral letter stays whole.
      .map((w) => (Array.from(w)[0] ?? '').toUpperCase())
      .join('')
  );
}
