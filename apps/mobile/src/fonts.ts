/**
 * The embedded fonts, by file (app.json lists them; pure, tested against the files).
 *
 * Android knows an embedded font by the name of its file. iOS goes by the name
 * written inside it, and shows its own font when it is asked for any other.
 */
export const FONT_FILES = {
  text: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semi: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  display: 'SpaceGrotesk_500Medium',
  displaySemi: 'SpaceGrotesk_600SemiBold',
  mono: 'JetBrainsMono_500Medium',
  monoSemi: 'JetBrainsMono_600SemiBold',
} as const;

/** `Inter_600SemiBold.ttf` calls itself "Inter-SemiBold". */
export const nameInside = (file: string): string => file.replace(/_\d+/, '-');
