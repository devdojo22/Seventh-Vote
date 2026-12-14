import {
  Defs,
  Document,
  LinearGradient,
  Page,
  Rect,
  Stop,
  Svg,
  Text,
  View,
} from '@react-pdf/renderer';
import type { ReactNode } from 'react';
import { formatDateTime } from '@/features/dossiers/dossier-format';
import {
  Bullets,
  Callout,
  ChecksCallout,
  DisclaimerLine,
  EvidenceList,
  Glyph,
  PageFooter,
  SourceLink,
  Txt,
} from '@/features/session/report/pdf-kit';
import { abstainNote } from '@/features/prep/prep-brief';
import { COLORS, FONT, pdfText, SIZE, styles } from '@/features/session/report/pdf-theme';
import { citationSourceName } from '@/features/simulation/simulation-citations';
import { NOT_A_QUOTE } from '@/features/simulation/simulation-text';
import { initials } from '@/lib/members';
import type { StanceLabel } from '@/types/simulation';
import type { PrepReport } from './prep-report';

const AI_BASIS = 'Simulated by AI from the cited dossier evidence.';

const HEADER_STANCE: Record<StanceLabel, { bg: string; text: string }> = {
  'Strong Oppose': { bg: COLORS.brickBg, text: COLORS.brick },
  'Lean Oppose': { bg: COLORS.brickBg, text: COLORS.brick },
  Undecided: { bg: '#f3f4f6', text: '#4a5966' },
  Abstain: { bg: COLORS.white, text: '#4a5966' },
  'Lean Support': { bg: COLORS.pineBg, text: COLORS.pine },
  'Strong Support': { bg: COLORS.pineBg, text: COLORS.pine },
};

const HEADER_HEIGHT = 92;

function HeaderPill({ children, bg, color }: { children: string; bg: string; color: string }) {
  return (
    <Txt style={[styles.pill, { fontWeight: 600, backgroundColor: bg, color, borderRadius: 8 }]}>
      {children}
    </Txt>
  );
}

function Header({ report }: { report: PrepReport }) {
  const { answer } = report;
  const stance = HEADER_STANCE[answer.stance];
  return (
    <View style={{ height: HEADER_HEIGHT, borderRadius: 11, overflow: 'hidden' }} wrap={false}>
      <Svg width="540" height={HEADER_HEIGHT} style={{ position: 'absolute', top: 0, left: 0 }}>
        <Defs>
          <LinearGradient id="navy" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={COLORS.navy} />
            <Stop offset="0.55" stopColor={COLORS.navy} />
            <Stop offset="1" stopColor="#1d3b4f" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="540" height={HEADER_HEIGHT} fill="url(#navy)" />
      </Svg>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          paddingHorizontal: 20,
          height: HEADER_HEIGHT,
        }}
      >
        <View
          style={{
            width: 40,
            height: 40,
            borderRadius: 20,
            backgroundColor: '#f8eedb',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Txt
            style={{
              fontFamily: FONT.jakarta,
              fontWeight: 800,
              fontSize: 12,
              color: COLORS.navy,
              lineHeight: 1,
            }}
          >
            {initials(answer.memberName)}
          </Txt>
        </View>
        <View style={{ flex: 1 }}>
          <Txt style={[styles.eyebrow, { letterSpacing: 1.4 }]}>Rehearsal brief</Txt>
          <Txt
            style={{
              fontFamily: FONT.display,
              fontWeight: 700,
              fontSize: 15,
              color: COLORS.white,
              marginTop: 1,
            }}
          >
            {answer.memberName}
          </Txt>
          <View style={{ flexDirection: 'row', gap: 4, marginTop: 4 }}>
            {answer.district && (
              <HeaderPill bg="#2b4153" color={COLORS.white}>
                {answer.district}
              </HeaderPill>
            )}
            <HeaderPill bg={stance.bg} color={stance.text}>
              {answer.stance}
            </HeaderPill>
            <HeaderPill
              bg={COLORS.gold2}
              color={COLORS.amber}
            >{`${answer.confidence} confidence`}</HeaderPill>
          </View>
        </View>
      </View>
    </View>
  );
}

function BriefCard({
  title,
  basis,
  children,
  flex,
}: {
  title: string;
  basis: string;
  children: ReactNode;
  flex?: boolean;
}) {
  return (
    <View style={[styles.card, { padding: 14 }, flex ? { flex: 1 } : {}]} wrap={false}>
      <Txt style={{ fontFamily: FONT.display, fontWeight: 700, fontSize: 9.5, color: COLORS.navy }}>
        {title}
      </Txt>
      <View style={{ flexGrow: 1, marginTop: 7 }}>{children}</View>
      <View
        style={{ borderTopWidth: 0.6, borderTopColor: COLORS.line2, paddingTop: 6, marginTop: 9 }}
      >
        <Txt style={{ fontSize: 6.4, color: COLORS.muted }}>{basis}</Txt>
      </View>
    </View>
  );
}

function Pitch({ report }: { report: PrepReport }) {
  return (
    <View style={[styles.card, { padding: 14 }]} wrap={false}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Txt style={styles.eyebrow}>Your pitch</Txt>
        <Txt style={styles.small}>{`${report.category} · ${report.ask}`}</Txt>
      </View>
      <Txt style={{ fontSize: SIZE.body, color: COLORS.ink, marginTop: 6, lineHeight: 1.5 }}>
        {report.pitch}
      </Txt>
    </View>
  );
}

function OpeningResponse({ report }: { report: PrepReport }) {
  const { answer } = report;
  return (
    <View style={[styles.card, { padding: 14 }]} wrap={false}>
      <Txt style={{ fontFamily: FONT.display, fontWeight: 700, fontSize: 9.5, color: COLORS.navy }}>
        Simulated opening response
      </Txt>
      <View
        style={{
          flexDirection: 'row',
          gap: 8,
          backgroundColor: COLORS.amberBg,
          borderRadius: 7,
          paddingVertical: 11,
          paddingHorizontal: 12,
          marginTop: 8,
        }}
      >
        <Txt
          style={{
            fontFamily: FONT.jakarta,
            fontWeight: 800,
            fontSize: 22,
            color: COLORS.gold,
            lineHeight: 1,
          }}
        >
          “
        </Txt>
        <Txt
          style={{
            flex: 1,
            fontStyle: 'italic',
            fontSize: 8.8,
            color: '#25374a',
            lineHeight: 1.55,
          }}
        >
          {answer.answer}
        </Txt>
      </View>
      {answer.citations.length > 0 && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 8 }}>
          {answer.citations.map((source) => (
            <View
              key={source.label}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                backgroundColor: COLORS.paper,
                borderWidth: 0.6,
                borderColor: COLORS.line2,
                borderRadius: 4,
                paddingVertical: 2.5,
                paddingHorizontal: 5,
              }}
            >
              <Text style={{ fontWeight: 700, fontSize: 6.5, color: COLORS.navy }}>
                {pdfText(source.label)}
              </Text>
              <SourceLink name={citationSourceName(source)} url={source.sourceUrl} size={6.5} />
            </View>
          ))}
        </View>
      )}
      <Txt style={{ fontSize: 6.4, color: COLORS.muted, marginTop: 6 }}>{NOT_A_QUOTE}</Txt>
    </View>
  );
}

function StatusLine({ report }: { report: PrepReport }) {
  return (
    <View
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 10,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 4,
          backgroundColor: COLORS.pineBg,
          borderRadius: 10,
          paddingVertical: 4,
          paddingHorizontal: 8,
        }}
      >
        <Glyph name="check" size={8} color={COLORS.pine} />
        <Txt
          style={{
            fontFamily: FONT.jakarta,
            fontWeight: 600,
            fontSize: SIZE.body,
            color: COLORS.pine,
          }}
        >
          1-on-1 Prep · Brief ready
        </Txt>
      </View>
      <Txt
        style={styles.small}
      >{`${report.councilName} · Generated ${formatDateTime(report.generatedAt.toISOString())}`}</Txt>
    </View>
  );
}

export function PrepReportPdf({ report }: { report: PrepReport }) {
  const { answer } = report;
  const gap = <View style={{ height: 10 }} />;
  const abstain = abstainNote(answer.stance);
  return (
    <Document
      title={pdfText(`Rehearsal brief — ${answer.memberName}`)}
      author="Seventh Vote"
      subject={pdfText(`${report.category} · ${report.ask}`)}
      creator="Seventh Vote"
      producer="Seventh Vote"
    >
      <Page size="LETTER" style={styles.page}>
        <PageFooter label={`Seventh Vote · Rehearsal brief · ${report.councilName}`} />
        <StatusLine report={report} />
        <Header report={report} />
        {gap}
        <Pitch report={report} />
        {answer.checks && answer.checks.length > 0 && (
          <>
            {gap}
            <ChecksCallout checks={answer.checks} />
          </>
        )}
        {answer.basis === 'unreviewed' && (
          <>
            {gap}
            <Callout title="Based on an unreviewed draft">
              <Txt style={{ fontSize: SIZE.body, color: COLORS.amber }}>
                {`No version of ${answer.memberName}’s dossier has been approved yet, so this brief uses version ${String(answer.versionNo)}, which nobody has reviewed.`}
              </Txt>
            </Callout>
          </>
        )}
        {gap}
        <OpeningResponse report={report} />
        {gap}
        <BriefCard title="Why this stance" basis={AI_BASIS}>
          <Txt style={{ fontSize: SIZE.body, color: COLORS.ink, lineHeight: 1.55 }}>
            {answer.reasoning}
          </Txt>
          {abstain && (
            <View
              style={{
                marginTop: 6,
                padding: 6,
                borderWidth: 0.6,
                borderStyle: 'dashed',
                borderColor: '#8a97a3',
                borderRadius: 4,
              }}
            >
              <Txt style={{ fontSize: SIZE.small, color: COLORS.muted, lineHeight: 1.5 }}>
                {abstain}
              </Txt>
            </View>
          )}
        </BriefCard>
        {gap}
        <View style={{ flexDirection: 'row', gap: 8 }} wrap={false}>
          <BriefCard title="What to avoid" basis={AI_BASIS} flex>
            <Bullets items={answer.concerns} />
          </BriefCard>
          <BriefCard title="What a “yes” requires" basis={AI_BASIS} flex>
            <Bullets items={answer.levers} />
          </BriefCard>
          <BriefCard title="Likely questions" basis={AI_BASIS} flex>
            <Bullets items={answer.questions} />
          </BriefCard>
        </View>
        {gap}
        <View style={[styles.card, { padding: 14 }]}>
          <Txt
            style={{
              fontFamily: FONT.display,
              fontWeight: 700,
              fontSize: 9.5,
              color: COLORS.navy,
              marginBottom: 4,
            }}
          >
            Evidence the simulation relied on
          </Txt>
          {answer.citations.length === 0 ? (
            <Txt style={[styles.small, { fontStyle: 'italic' }]}>
              No dossier evidence was cited, so treat this read as a low-information guess.
            </Txt>
          ) : (
            <EvidenceList citations={answer.citations} />
          )}
          <View
            style={{
              borderTopWidth: 0.6,
              borderTopColor: COLORS.line2,
              paddingTop: 6,
              marginTop: 6,
            }}
          >
            <Txt style={{ fontSize: 6.4, color: COLORS.muted }}>
              {`From ${answer.memberName}’s dossier, version ${String(answer.versionNo)}.`}
            </Txt>
          </View>
        </View>
        {report.dataGaps.length > 0 && (
          <>
            {gap}
            <Callout title="Data-gap warning">
              <Bullets items={report.dataGaps} />
            </Callout>
          </>
        )}
        <DisclaimerLine text={report.disclaimer} />
      </Page>
    </Document>
  );
}
