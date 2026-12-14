// Shared building blocks for the PDF briefs, drawn to match the app's own components (named on each).
import { Circle, Link, Path, Rect, Svg, Text, View, type TextProps } from '@react-pdf/renderer';
import type { ReactNode } from 'react';
import { EVIDENCE_PIECE_KIND_LABELS } from '@/data/evidence-kinds';
import type { SimulationCheck, SimulationCitation } from '@/features/simulation/simulation-api';
import { citationSourceName } from '@/features/simulation/simulation-citations';
import { NOTHING_IN_EVIDENCE } from '@/features/simulation/simulation-text';
import { initials } from '@/lib/members';
import { isHttpUrl } from '@/lib/url';
import type { StanceLabel } from '@/types/simulation';
import {
  absoluteLineHeight,
  COLORS,
  FONT,
  pdfText,
  SIZE,
  STANCE_COLORS,
  styles,
} from './pdf-theme';

type Style = Exclude<NonNullable<TextProps['style']>, readonly unknown[]>;
type PdfStyle = Style | readonly Style[];

function flatten(style: PdfStyle | undefined): Style[] {
  if (!style) return [];
  return Array.isArray(style) ? [...(style as readonly Style[])] : [style as Style];
}

export function Txt({ children, style }: { children: string; style?: PdfStyle }) {
  const own = flatten(style);
  const merged = own.reduce<Style>((all, s) => ({ ...all, ...s }), {});
  return (
    <Text style={[...own, { lineHeight: absoluteLineHeight(merged) }]}>{pdfText(children)}</Text>
  );
}

export type GlyphName = 'alert' | 'pencil' | 'help' | 'lock' | 'sliders' | 'check' | 'minus';

const STROKE = {
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  fill: 'none',
} as const;

export function Glyph({
  name,
  size = 9,
  color,
}: {
  name: GlyphName;
  size?: number;
  color: string;
}) {
  const s = { ...STROKE, stroke: color };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === 'alert' && (
        <>
          <Path
            {...s}
            d="M10.3 3.9 2.4 17.6A2 2 0 0 0 4.1 20.6h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"
          />
          <Path {...s} d="M12 9v4m0 4h.01" />
        </>
      )}
      {name === 'pencil' && (
        <Path {...s} d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z" />
      )}
      {name === 'help' && (
        <>
          <Circle {...s} cx={12} cy={12} r={9} />
          <Path {...s} d="M9.6 9.3a2.5 2.5 0 0 1 4.8 1c0 1.7-2.4 2.2-2.4 3.7M12 17h.01" />
        </>
      )}
      {name === 'lock' && (
        <>
          <Rect {...s} x={4} y={11} width={16} height={10} rx={2} />
          <Path {...s} d="M8 11V7a4 4 0 0 1 8 0v4" />
        </>
      )}
      {name === 'sliders' && (
        <>
          <Path {...s} d="M4 7h9m4 0h3M4 17h3m4 0h9" />
          <Circle {...s} cx={15} cy={7} r={2} />
          <Circle {...s} cx={9} cy={17} r={2} />
        </>
      )}
      {name === 'check' && <Path {...s} d="m5 12.5 4.5 4.5L19 7.5" />}
      {name === 'minus' && (
        <>
          <Circle {...s} cx={12} cy={12} r={9} />
          <Path {...s} d="M8 12h8" />
        </>
      )}
    </Svg>
  );
}


export function StancePill({ stance }: { stance: StanceLabel }) {
  const { bg, text, border, dashed } = STANCE_COLORS[stance];
  return (
    <Txt
      style={[
        styles.pill,
        { backgroundColor: bg, color: text },
        border ? { borderWidth: 0.6, borderColor: border } : {},
        dashed ? { borderStyle: 'dashed' } : {},
      ]}
    >
      {stance}
    </Txt>
  );
}

export type BadgeTone = 'neutral' | 'white' | 'amber' | 'pine';

const BADGE_TONES: Record<BadgeTone, { bg: string; text: string; border: string }> = {
  neutral: { bg: COLORS.paper, text: COLORS.muted, border: COLORS.line },
  white: { bg: COLORS.white, text: COLORS.navySoft, border: COLORS.line },
  amber: { bg: COLORS.amberBg, text: COLORS.amber, border: COLORS.goldBorder },
  pine: { bg: COLORS.pineBg, text: COLORS.pine, border: COLORS.pineBorder },
};

export function Badge({ children, tone = 'neutral' }: { children: string; tone?: BadgeTone }) {
  const { bg, text, border } = BADGE_TONES[tone];
  return (
    <Txt
      style={[
        styles.pill,
        { backgroundColor: bg, color: text, borderWidth: 0.6, borderColor: border },
      ]}
    >
      {children}
    </Txt>
  );
}

export function Avatar({ name, size = 20 }: { name: string; size?: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: COLORS.navy2,
        borderWidth: 1.2,
        borderColor: '#f3e7c7',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Txt
        style={{
          fontFamily: FONT.jakarta,
          fontWeight: 700,
          fontSize: size * 0.36,
          color: COLORS.gold2,
          lineHeight: 1,
        }}
      >
        {initials(name)}
      </Txt>
    </View>
  );
}

export function Meter({ percent }: { percent: number }) {
  const width = Math.min(100, Math.max(0, percent));
  return (
    <View style={{ height: 3.5, borderRadius: 2, backgroundColor: COLORS.line2 }}>
      <View
        style={{
          width: `${String(width)}%`,
          height: 3.5,
          borderRadius: 2,
          backgroundColor: COLORS.gold,
        }}
      />
    </View>
  );
}

export function Dot({ color, size = 5 }: { color: string; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
  );
}

export function Bullets({ items, size = SIZE.body }: { items: readonly string[]; size?: number }) {
  if (items.length === 0) {
    return <Txt style={[styles.small, { fontStyle: 'italic' }]}>{NOTHING_IN_EVIDENCE}</Txt>;
  }
  return (
    <View>
      {items.map((item) => (
        <View key={item} style={styles.listItem}>
          <View style={styles.bullet} />
          <Txt style={{ flex: 1, fontSize: size, color: COLORS.ink }}>{item}</Txt>
        </View>
      ))}
    </View>
  );
}

export function SourceLink({
  name,
  url,
  size = SIZE.small,
}: {
  name: string;
  url: string;
  size?: number;
}) {
  if (!isHttpUrl(url))
    return <Text style={{ fontSize: size, color: COLORS.muted }}>{pdfText(name)}</Text>;
  return (
    <Link src={url} style={[styles.link, { fontSize: size }]}>
      {pdfText(name)}
    </Link>
  );
}

export function Callout({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View
      wrap={false}
      style={{
        flexDirection: 'row',
        gap: 7,
        backgroundColor: COLORS.amberBg,
        borderWidth: 0.75,
        borderColor: COLORS.goldBorder,
        borderRadius: 7,
        padding: 10,
      }}
    >
      <View style={{ marginTop: 1 }}>
        <Glyph name="alert" size={9} color={COLORS.gold} />
      </View>
      <View style={{ flex: 1 }}>
        {title && <Txt style={[styles.strong, { fontSize: SIZE.body }]}>{title}</Txt>}
        <View style={{ marginTop: title ? 2 : 0 }}>{children}</View>
      </View>
    </View>
  );
}

export function ChecksCallout({ checks }: { checks: readonly SimulationCheck[] | undefined }) {
  if (!checks || checks.length === 0) return null;
  return (
    <Callout title="Check before relying on this">
      <Bullets items={checks.map((check) => check.message)} />
    </Callout>
  );
}

export function SectionHeading({
  title,
  note,
  keep = 240,
}: {
  title: string;
  note?: string;
  keep?: number;
}) {
  return (
    <View style={styles.sectionHeader} minPresenceAhead={keep} wrap={false}>
      <Txt style={styles.sectionTitle}>{title}</Txt>
      {note && <Txt style={styles.sectionNote}>{note}</Txt>}
    </View>
  );
}

export function EvidenceList({
  citations,
  size = SIZE.body,
}: {
  citations: readonly SimulationCitation[];
  size?: number;
}) {
  return (
    <View>
      {citations.map((c, i) => (
        <View
          key={c.label}
          wrap={false}
          style={{
            flexDirection: 'row',
            gap: 8,
            paddingVertical: 6,
            borderTopWidth: i === 0 ? 0 : 0.6,
            borderTopColor: COLORS.line2,
          }}
        >
          <View
            style={{
              width: 17,
              height: 17,
              borderRadius: 4,
              backgroundColor: COLORS.navy,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Txt style={{ fontWeight: 700, fontSize: 6, color: COLORS.white, lineHeight: 1 }}>
              {c.label}
            </Txt>
          </View>
          <View style={{ flex: 1 }}>
            <Txt style={{ fontSize: size, color: COLORS.ink }}>{c.text}</Txt>
            <Text style={{ fontSize: SIZE.small, color: COLORS.muted, marginTop: 1.5 }}>
              {pdfText(`${EVIDENCE_PIECE_KIND_LABELS[c.kind]} · `)}
              <SourceLink name={citationSourceName(c)} url={c.sourceUrl} />
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}

export function EvidenceTraceLine({ citations }: { citations: readonly SimulationCitation[] }) {
  return (
    <View style={[styles.paperBox, { paddingVertical: 7, paddingHorizontal: 9 }]}>
      <Text
        style={{
          fontSize: SIZE.small,
          color: COLORS.muted,
          lineHeight: absoluteLineHeight({ fontSize: SIZE.small }),
        }}
      >
        <Text style={styles.strong}>Evidence trace</Text>
        {citations.length === 0 && pdfText(' · No dossier evidence was cited')}
        {citations.map((c) => (
          <Text key={c.label}>
            {' · '}
            <Text style={styles.strong}>{c.label}</Text>
            {' · '}
            <SourceLink name={citationSourceName(c)} url={c.sourceUrl} />
          </Text>
        ))}
      </Text>
    </View>
  );
}

export function PageFooter({ label }: { label: string }) {
  return (
    <View style={styles.footer} fixed>
      <Text>{pdfText(label)}</Text>
      <Text
        render={({ pageNumber, totalPages }) =>
          `Page ${String(pageNumber)} of ${String(totalPages)}`
        }
      />
    </View>
  );
}

export function DisclaimerLine({ text }: { text: string }) {
  const [lead, ...rest] = text.split('. ');
  return (
    <View
      wrap={false}
      style={{ marginTop: 18, paddingTop: 10, borderTopWidth: 0.75, borderTopColor: COLORS.line }}
    >
      <Text
        style={{
          fontSize: SIZE.small,
          color: COLORS.muted,
          lineHeight: absoluteLineHeight({ fontSize: SIZE.small }),
        }}
      >
        <Text style={styles.strong}>{pdfText(`${lead ?? ''}.`)}</Text>
        {rest.length > 0 && pdfText(` ${rest.join('. ')}`)}
      </Text>
    </View>
  );
}
