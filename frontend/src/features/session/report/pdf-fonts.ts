import { Font } from '@react-pdf/renderer';
import montserrat400 from '@fontsource/montserrat/files/montserrat-latin-400-normal.woff?url';
import montserrat400Italic from '@fontsource/montserrat/files/montserrat-latin-400-italic.woff?url';
import montserrat600 from '@fontsource/montserrat/files/montserrat-latin-600-normal.woff?url';
import montserrat700 from '@fontsource/montserrat/files/montserrat-latin-700-normal.woff?url';
import palanquin600 from '@fontsource/palanquin/files/palanquin-latin-600-normal.woff?url';
import palanquin700 from '@fontsource/palanquin/files/palanquin-latin-700-normal.woff?url';
import jakarta400 from '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-400-normal.woff?url';
import jakarta600 from '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-600-normal.woff?url';
import jakarta700 from '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-700-normal.woff?url';
import jakarta800 from '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-800-normal.woff?url';

export const FONT_FAMILY = {
  sans: 'Montserrat',
  display: 'Palanquin',
  jakarta: 'Plus Jakarta Sans',
} as const;

export interface PdfFontFile {
  family: (typeof FONT_FAMILY)[keyof typeof FONT_FAMILY];
  fontWeight: 400 | 600 | 700 | 800;
  fontStyle: 'normal' | 'italic';
  src: string;
}

export const PDF_FONT_FILES: readonly PdfFontFile[] = [
  { family: FONT_FAMILY.sans, fontWeight: 400, fontStyle: 'normal', src: montserrat400 },
  { family: FONT_FAMILY.sans, fontWeight: 400, fontStyle: 'italic', src: montserrat400Italic },
  { family: FONT_FAMILY.sans, fontWeight: 600, fontStyle: 'normal', src: montserrat600 },
  { family: FONT_FAMILY.sans, fontWeight: 700, fontStyle: 'normal', src: montserrat700 },
  { family: FONT_FAMILY.display, fontWeight: 600, fontStyle: 'normal', src: palanquin600 },
  { family: FONT_FAMILY.display, fontWeight: 700, fontStyle: 'normal', src: palanquin700 },
  { family: FONT_FAMILY.jakarta, fontWeight: 400, fontStyle: 'normal', src: jakarta400 },
  { family: FONT_FAMILY.jakarta, fontWeight: 600, fontStyle: 'normal', src: jakarta600 },
  { family: FONT_FAMILY.jakarta, fontWeight: 700, fontStyle: 'normal', src: jakarta700 },
  { family: FONT_FAMILY.jakarta, fontWeight: 800, fontStyle: 'normal', src: jakarta800 },
];

let registered = false;

export function registerPdfFonts(
  resolve: (file: PdfFontFile) => string = (file) => file.src,
): void {
  if (registered) return;
  registered = true;
  for (const family of Object.values(FONT_FAMILY)) {
    Font.register({
      family,
      fonts: PDF_FONT_FILES.filter((file) => file.family === family).map((file) => ({
        src: resolve(file),
        fontWeight: file.fontWeight,
        fontStyle: file.fontStyle,
      })),
    });
  }
  Font.registerHyphenationCallback((word) => [word]);
}
