import { StyleSheet } from '@react-pdf/renderer';
import { STANCE_LABELS, type StanceLabel } from '@/types/simulation';
import { FONT_FAMILY } from './pdf-fonts';

export const COLORS = {
  navy: '#0d2438',
  navy2: '#17344d',
  ink: '#142332',
  muted: '#5a6b7a',
  paper: '#f4f6f8',
  line: '#dde4ea',
  line2: '#edf1f4',
  gold: '#c89b3c',
  gold2: '#f0dfb3',
  goldTint: '#f6ecd3',
  pine: '#23725a',
  pineBg: '#e7f2ed',
  brick: '#a2473d',
  brickBg: '#f8ebe8',
  amber: '#7a5419',
  amberBg: '#fbf3e2',
  steel: '#346785',
  steelBg: '#e9f1f6',
  white: '#ffffff',
  goldBorder: '#ecd8ae',
  pineBorder: '#c8dcd5',
  navySoft: '#3d5060',
  paperSoft: '#f9fafb',
  amberBorder: '#e4d6c0',
} as const;

export const STANCE_COLORS: Record<
  StanceLabel,
  { bg: string; text: string; bar: string; border?: string; dashed?: boolean }
> = {
  'Strong Oppose': { bg: COLORS.brick, text: COLORS.white, bar: COLORS.brick },
  'Lean Oppose': { bg: COLORS.brickBg, text: COLORS.brick, bar: '#d0a39e' },
  Undecided: { bg: COLORS.paper, text: '#566572', bar: '#9ab3c2', border: COLORS.line },
  Abstain: { bg: COLORS.white, text: '#566572', bar: '#d6c9b1', border: '#8a97a3', dashed: true },
  'Lean Support': { bg: COLORS.pineBg, text: COLORS.pine, bar: '#91b9ad' },
  'Strong Support': { bg: COLORS.pine, text: COLORS.white, bar: COLORS.pine },
};
export const NOT_VOTING_BAR = '#cfd3d7';

export function isStanceLabel(value: string): value is StanceLabel {
  return (STANCE_LABELS as readonly string[]).includes(value);
}

const REPLACEMENTS: Record<string, string> = {
  '→': '->',
  '←': '<-',
  '≥': '>=',
  '≤': '<=',
  '≈': '~',
  '≠': '!=',
  '−': '-',
  ' ': ' ',
  ' ': ' ',
  '​': '',
};

export function pdfText(text: string): string {
  return Array.from(text.normalize('NFC'), (char) => {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\n' || (code >= 0x20 && code <= 0xff) || (code >= 0x2010 && code <= 0x2027)) {
      return REPLACEMENTS[char] ?? char;
    }
    return REPLACEMENTS[char] ?? '';
  }).join('');
}

export const FONT = FONT_FAMILY;


export const SIZE = {
  eyebrow: 6.5, // text-[11px] uppercase
  small: 7, // text-xs
  body: 7.6, // text-[13px]
  bodyLg: 8.2, // text-sm
  name: 8.8, // text-[15px] font-bold
  heading: 10, // text-[17px]
  title: 11.5, // text-xl
  titleLg: 12.5, // text-[22px]
  section: 13, // SectionHeading text-2xl
  figure: 15, // text-3xl
  hero: 18, // text-[32px]
} as const;

const BASE_LINE_HEIGHT = 1.4;

export function absoluteLineHeight(style: { fontSize?: unknown; lineHeight?: unknown }): string {
  const fontSize = typeof style.fontSize === 'number' ? style.fontSize : SIZE.body;
  const multiplier = typeof style.lineHeight === 'number' ? style.lineHeight : BASE_LINE_HEIGHT;
  return `${(fontSize * multiplier).toFixed(2)}pt`;
}

const RADIUS = { panel: 11, card: 9, box: 7, chip: 5 } as const;

const CARD = {
  backgroundColor: COLORS.white,
  borderWidth: 0.75,
  borderColor: COLORS.line,
  borderRadius: RADIUS.card,
};

export const styles = StyleSheet.create({
  page: {
    paddingTop: 34,
    paddingBottom: 54,
    paddingHorizontal: 36,
    fontFamily: FONT.sans,
    fontSize: SIZE.body,
    color: COLORS.ink,
    backgroundColor: COLORS.paper,
  },
  footer: {
    position: 'absolute',
    bottom: 22,
    left: 36,
    right: 36,
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 0.75,
    borderTopColor: COLORS.line,
    paddingTop: 7,
    fontSize: 6.5,
    color: COLORS.muted,
  },

  card: { ...CARD, padding: 16 },
  panel: { ...CARD, borderRadius: RADIUS.panel },
  box: { borderWidth: 0.75, borderColor: COLORS.line, borderRadius: RADIUS.box },
  paperBox: { backgroundColor: COLORS.paper, borderRadius: RADIUS.box },

  eyebrow: {
    fontFamily: FONT.sans,
    fontWeight: 700,
    fontSize: SIZE.eyebrow,
    letterSpacing: 1.1,
    textTransform: 'uppercase',
    color: COLORS.gold,
  },
  subheading: {
    fontFamily: FONT.sans,
    fontWeight: 700,
    fontSize: SIZE.eyebrow,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: COLORS.navySoft,
    marginBottom: 5,
  },
  displayTitle: { fontFamily: FONT.display, fontWeight: 700, fontSize: SIZE.title },
  muted: { fontSize: SIZE.body, color: COLORS.muted },
  small: { fontSize: SIZE.small, color: COLORS.muted },
  strong: { fontWeight: 700, color: COLORS.navy },
  link: { color: COLORS.steel, textDecoration: 'underline' },

  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginBottom: 8,
    marginTop: 20,
  },
  sectionTitle: {
    fontFamily: FONT.display,
    fontWeight: 700,
    fontSize: SIZE.section,
    color: COLORS.navy,
  },
  sectionNote: { fontSize: SIZE.small, fontWeight: 600, color: COLORS.muted },

  pill: {
    fontWeight: 600,
    fontSize: 6.6,
    lineHeight: 1,
    borderRadius: 8,
    paddingVertical: 3.2,
    paddingHorizontal: 6.5,
  },
  listItem: { flexDirection: 'row', gap: 5, marginBottom: 3.5 },
  bullet: { width: 3, height: 3, borderRadius: 1.5, backgroundColor: COLORS.gold, marginTop: 3.6 },
  footnote: {
    fontSize: SIZE.small,
    color: COLORS.muted,
    borderTopWidth: 0.75,
    borderTopColor: COLORS.line2,
    paddingTop: 9,
    marginTop: 12,
  },
});
