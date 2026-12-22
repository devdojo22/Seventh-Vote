// The Council Session PDF brief. Laid out like the results page (features/session/results/*), section by
// section and in the same order, using the same copy, colours and type families.
import { Document, Page, Path, Svg, Text, View } from '@react-pdf/renderer';
import type { ReactNode } from 'react';
import { formatDateTime } from '@/features/dossiers/dossier-format';
import type { ResultNotice, ResultNoticeKind } from '@/features/session/results/result-notices';
import type { SimulationAnswer } from '@/features/simulation/simulation-api';
import { NOT_A_QUOTE, NOTHING_IN_EVIDENCE } from '@/features/simulation/simulation-text';
import type { OutcomeTone, ProjectedOutcome } from '@/lib/simulation/session-summary';
import type { StanceLabel } from '@/types/simulation';
import {
  Avatar,
  Badge,
  Bullets,
  ChecksCallout,
  DisclaimerLine,
  Dot,
  EvidenceList,
  EvidenceTraceLine,
  Glyph,
  Meter,
  PageFooter,
  SectionHeading,
  StancePill,
  Txt,
  type GlyphName,
} from './pdf-kit';
import {
  absoluteLineHeight,
  COLORS,
  FONT,
  isStanceLabel,
  NOT_VOTING_BAR,
  pdfText,
  SIZE,
  STANCE_COLORS,
  styles,
} from './pdf-theme';
import { NO_FLIP_PATH } from '../whip-summary';
import type {
  ReportMember,
  ReportPivotalMember,
  ReportWhip,
  SessionReport,
} from './session-report';

const HEADLINE_COLORS: Record<SessionReport['outcome']['tone'], string> = {
  positive: COLORS.pine,
  negative: COLORS.brick,
  attention: COLORS.amber,
  neutral: COLORS.navy,
};

function StatusLine({ report }: { report: SessionReport }) {
  const reads = report.members.filter((m) => m.answer).length;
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
          {`Session complete · ${String(reads)} ${reads === 1 ? 'read' : 'reads'}`}
        </Txt>
      </View>
      <Txt style={styles.small}>
        {`${report.councilName} · Generated ${formatDateTime(report.generatedAt.toISOString())}`}
      </Txt>
    </View>
  );
}

const TONES: Record<
  OutcomeTone,
  { bg: string; border: string; headline: string; track: string; progress: string }
> = {
  short: {
    bg: COLORS.amberBg,
    border: COLORS.goldBorder,
    headline: COLORS.amber,
    track: COLORS.gold2,
    progress: COLORS.gold,
  },
  met: {
    bg: COLORS.pineBg,
    border: COLORS.pineBorder,
    headline: COLORS.pine,
    track: '#d3e5df',
    progress: COLORS.pine,
  },
  neutral: {
    bg: COLORS.paper,
    border: COLORS.line,
    headline: COLORS.navy,
    track: COLORS.line,
    progress: COLORS.navy,
  },
};

const RING = 58;
const RING_STROKE = 6;
const RADIUS = (RING - RING_STROKE) / 2;
const MID = RING / 2;

function at(turn: number, radius: number) {
  const angle = turn * 2 * Math.PI - Math.PI / 2;
  return { x: MID + radius * Math.cos(angle), y: MID + radius * Math.sin(angle) };
}

function arcPath(turn: number): string {
  const end = at(Math.min(turn, 0.9999), RADIUS);
  const start = at(0, RADIUS);
  return `M ${String(start.x)} ${String(start.y)} A ${String(RADIUS)} ${String(RADIUS)} 0 ${turn > 0.5 ? '1' : '0'} 1 ${String(end.x)} ${String(end.y)}`;
}

function OutcomeRing({
  ring,
  tone,
}: {
  ring: NonNullable<ProjectedOutcome['ring']>;
  tone: OutcomeTone;
}) {
  const colors = TONES[tone];
  const progress = ring.max > 0 ? Math.min(1, ring.value / ring.max) : 0;
  const tickTurn = ring.max > 0 ? Math.min(ring.target, ring.max) / ring.max : 0;
  const reach = RING_STROKE / 2 + 2;
  const inner = at(tickTurn, RADIUS - reach);
  const outer = at(tickTurn, RADIUS + reach);
  return (
    <View style={{ width: RING, height: RING }}>
      <Svg width={RING} height={RING} viewBox={`0 0 ${String(RING)} ${String(RING)}`}>
        <Path
          d={`M ${String(MID)} ${String(MID - RADIUS)} A ${String(RADIUS)} ${String(RADIUS)} 0 1 1 ${String(MID - 0.01)} ${String(MID - RADIUS)}`}
          stroke={colors.track}
          strokeWidth={RING_STROKE}
          fill="none"
        />
        {ring.value > 0 && (
          <Path
            d={arcPath(progress)}
            stroke={colors.progress}
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            fill="none"
          />
        )}
        <Path
          d={`M ${String(inner.x)} ${String(inner.y)} L ${String(outer.x)} ${String(outer.y)}`}
          stroke={COLORS.navy}
          strokeWidth={1.6}
          strokeLinecap="round"
        />
      </Svg>
      <View
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: RING,
          height: RING,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Txt
          style={{
            fontFamily: FONT.jakarta,
            fontWeight: 800,
            fontSize: 15,
            color: COLORS.navy,
            lineHeight: 1,
          }}
        >
          {String(ring.value)}
        </Txt>
        <Txt
          style={{ fontSize: 6.2, color: COLORS.muted, marginTop: 1 }}
        >{`of ${String(ring.max)}`}</Txt>
      </View>
    </View>
  );
}

function OutcomeFigure({ projected }: { projected: ProjectedOutcome }) {
  const colors = TONES[projected.tone];
  return (
    <View
      style={{
        width: 214,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 13,
        backgroundColor: colors.bg,
        borderWidth: 0.75,
        borderColor: colors.border,
        borderRadius: 11,
        paddingVertical: 14,
        paddingHorizontal: 15,
      }}
    >
      {projected.ring && <OutcomeRing ring={projected.ring} tone={projected.tone} />}
      <View style={{ flex: 1 }}>
        <Txt style={[styles.eyebrow, { color: COLORS.muted }]}>Projected outcome</Txt>
        <Txt
          style={{
            fontFamily: FONT.jakarta,
            fontWeight: 800,
            fontSize: 13,
            color: colors.headline,
            marginTop: 2,
            lineHeight: 1.15,
          }}
        >
          {projected.headline}
        </Txt>
        <Txt style={{ fontSize: SIZE.body, color: COLORS.navySoft, marginTop: 3 }}>
          {projected.count}
        </Txt>
        <Txt style={{ fontSize: SIZE.body, color: COLORS.navySoft }}>{projected.gap}</Txt>
      </View>
    </View>
  );
}

function ResultsCard({ report }: { report: SessionReport }) {
  return (
    <View
      style={[styles.panel, { flexDirection: 'row', alignItems: 'center', gap: 18, padding: 20 }]}
      wrap={false}
    >
      <View style={{ flex: 1 }}>
        <Txt style={[styles.eyebrow, { fontFamily: FONT.jakarta }]}>Simulation result</Txt>
        <Txt
          style={{
            fontFamily: FONT.jakarta,
            fontWeight: 800,
            fontSize: SIZE.hero,
            color: COLORS.navy,
            marginTop: 5,
            lineHeight: 1.15,
            letterSpacing: -0.4,
          }}
        >
          {report.title}
        </Txt>
        <Txt
          style={{
            fontFamily: FONT.jakarta,
            fontSize: SIZE.bodyLg,
            color: COLORS.muted,
            marginTop: 6,
          }}
        >
          {report.meta}
        </Txt>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 9 }}>
          {report.tags.map((tag) => (
            <Txt
              key={tag}
              style={{
                fontFamily: FONT.jakarta,
                fontWeight: 600,
                fontSize: SIZE.small,
                color: COLORS.navySoft,
                backgroundColor: COLORS.paper,
                borderRadius: 5,
                paddingVertical: 3.5,
                paddingHorizontal: 7,
                lineHeight: 1,
              }}
            >
              {tag}
            </Txt>
          ))}
        </View>
      </View>
      <OutcomeFigure projected={report.projected} />
    </View>
  );
}

const NOTICE_GLYPHS: Record<ResultNoticeKind, GlyphName> = {
  drafts: 'pencil',
  evidence: 'help',
  abstentions: 'minus',
  oneShot: 'lock',
  threshold: 'sliders',
};

function NoticesCard({ notices }: { notices: readonly ResultNotice[] }) {
  if (notices.length === 0) return null;
  const attention = notices.filter((n) => n.attention).length;
  const columns = Math.min(notices.length, 4);
  return (
    <View
      style={[styles.panel, { marginTop: 10, paddingVertical: 14, paddingHorizontal: 18 }]}
      wrap={false}
    >
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingBottom: 9,
          borderBottomWidth: 0.75,
          borderBottomColor: COLORS.line2,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Glyph name="alert" size={11} color={COLORS.amber} />
          <Txt
            style={{
              fontFamily: FONT.jakarta,
              fontWeight: 700,
              fontSize: SIZE.heading,
              color: COLORS.navy,
            }}
          >
            Before you rely on this result
          </Txt>
        </View>
        {attention > 0 && (
          <Text style={{ fontFamily: FONT.jakarta, fontSize: SIZE.body, color: COLORS.muted }}>
            <Text style={{ fontWeight: 700, color: COLORS.amber }}>{String(attention)}</Text>
            {` ${attention === 1 ? 'needs' : 'need'} your attention`}
          </Text>
        )}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingTop: 11, rowGap: 11 }}>
        {notices.map((notice) => (
          <View key={notice.kind} style={{ width: `${String(100 / columns)}%`, paddingRight: 14 }}>
            <View
              style={{
                width: 19,
                height: 19,
                borderRadius: 5,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: notice.attention ? COLORS.goldTint : COLORS.steelBg,
                marginBottom: 7,
              }}
            >
              <Glyph
                name={NOTICE_GLYPHS[notice.kind]}
                size={9}
                color={notice.attention ? COLORS.amber : COLORS.navySoft}
              />
            </View>
            <Txt
              style={{
                fontFamily: FONT.jakarta,
                fontWeight: 700,
                fontSize: SIZE.bodyLg,
                color: COLORS.navy,
              }}
            >
              {notice.title}
            </Txt>
            <Txt
              style={{
                fontFamily: FONT.jakarta,
                fontSize: SIZE.body,
                color: COLORS.muted,
                marginTop: 3,
                lineHeight: 1.5,
              }}
            >
              {notice.body}
            </Txt>
          </View>
        ))}
      </View>
    </View>
  );
}

function TallyCard({ report }: { report: SessionReport }) {
  const { outcome } = report;
  const color = (key: string) => (isStanceLabel(key) ? STANCE_COLORS[key].bar : NOT_VOTING_BAR);
  return (
    <View style={[styles.card, { marginTop: 18 }]} wrap={false}>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          gap: 12,
        }}
      >
        <Txt style={[styles.displayTitle, { color: HEADLINE_COLORS[outcome.tone] }]}>
          {outcome.headline}
        </Txt>
        {outcome.detail && (
          <Txt style={[styles.small, { flexShrink: 1, textAlign: 'right' }]}>{outcome.detail}</Txt>
        )}
      </View>
      <View style={{ flexDirection: 'row', gap: 2.5, height: 7, marginTop: 12 }}>
        {report.tally
          .filter((s) => s.count > 0)
          .map((s) => (
            <View
              key={s.key}
              style={{
                flexGrow: s.count,
                flexBasis: 0,
                borderRadius: 3.5,
                backgroundColor: color(s.key),
              }}
            />
          ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 12 }}>
        {report.tally.map((s) => (
          <View
            key={s.key}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              backgroundColor: COLORS.paper,
              borderRadius: 7,
              paddingVertical: 6,
              paddingHorizontal: 9,
            }}
          >
            <Dot color={color(s.key)} />
            <Txt
              style={{
                fontFamily: FONT.jakarta,
                fontWeight: 700,
                fontSize: SIZE.body,
                color: COLORS.navy,
                lineHeight: 1,
              }}
            >
              {String(s.count)}
            </Txt>
            <Txt style={{ fontSize: SIZE.body, color: COLORS.muted, lineHeight: 1 }}>{s.label}</Txt>
          </View>
        ))}
      </View>
    </View>
  );
}

function PanelHeader({
  eyebrow,
  title,
  titleColor,
  desc,
  figure,
  caption,
  subcaption,
}: {
  eyebrow: string;
  title: string;
  titleColor: string;
  desc: string;
  figure: string;
  caption: string;
  subcaption?: string;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
      <View style={{ flex: 1 }}>
        <Txt style={styles.eyebrow}>{eyebrow}</Txt>
        <Txt
          style={[styles.displayTitle, { fontSize: SIZE.titleLg, color: titleColor, marginTop: 3 }]}
        >
          {title}
        </Txt>
        <Txt style={[styles.muted, { marginTop: 4, lineHeight: 1.5 }]}>{desc}</Txt>
      </View>
      <View
        style={[
          styles.paperBox,
          {
            borderRadius: 9,
            minWidth: 120,
            paddingVertical: 10,
            paddingHorizontal: 14,
            alignItems: 'center',
          },
        ]}
      >
        <Txt
          style={{
            fontFamily: FONT.jakarta,
            fontWeight: 700,
            fontSize: SIZE.figure,
            color: COLORS.navy,
            lineHeight: 1,
          }}
        >
          {figure}
        </Txt>
        <Txt
          style={{ fontWeight: 600, fontSize: SIZE.small, color: COLORS.navySoft, marginTop: 4 }}
        >
          {caption}
        </Txt>
        {subcaption && (
          <Txt style={{ fontSize: 6.4, color: COLORS.muted, marginTop: 1 }}>{subcaption}</Txt>
        )}
      </View>
    </View>
  );
}

function EmptyBox({ title, body }: { title: string; body: string }) {
  return (
    <View
      wrap={false}
      style={{
        borderWidth: 0.75,
        borderStyle: 'dashed',
        borderColor: COLORS.line,
        backgroundColor: COLORS.paperSoft,
        borderRadius: 7,
        paddingVertical: 13,
        paddingHorizontal: 12,
        alignItems: 'center',
      }}
    >
      <Txt style={[styles.strong, { fontSize: SIZE.body, textAlign: 'center' }]}>{title}</Txt>
      <Txt style={[styles.small, { marginTop: 2, textAlign: 'center' }]}>{body}</Txt>
    </View>
  );
}

function RankedRow({
  index,
  member,
  score,
  scoreSuffix,
  scoreLabel,
  leverLabel,
  first,
}: {
  index: number;
  member: ReportPivotalMember;
  score: number;
  scoreSuffix: string;
  scoreLabel: string;
  leverLabel: string;
  first: boolean;
}) {
  return (
    <View
      wrap={false}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 9,
        paddingHorizontal: 11,
        borderTopWidth: first ? 0 : 0.6,
        borderTopColor: COLORS.line2,
      }}
    >
      <View style={{ width: '37%', flexDirection: 'row', alignItems: 'center', gap: 7 }}>
        <Txt
          style={{
            width: 8,
            textAlign: 'right',
            fontFamily: FONT.jakarta,
            fontWeight: 700,
            fontSize: SIZE.body,
            color: '#a3adb6',
          }}
        >
          {String(index + 1)}
        </Txt>
        <Avatar name={member.name} size={18} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
            <Txt style={[styles.strong, { fontSize: SIZE.bodyLg, fontWeight: 600 }]}>
              {member.name}
            </Txt>
            {member.movable && scoreLabel === 'Priority' && (
              <Badge tone="amber">Most movable</Badge>
            )}
          </View>
          <Txt style={styles.small}>{`${member.district} · ${member.stance}`}</Txt>
        </View>
      </View>
      <View style={{ width: '27%' }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 3 }}>
          <Txt style={[styles.small, { fontWeight: 600 }]}>{scoreLabel}</Txt>
          <Text style={{ fontSize: SIZE.small, color: COLORS.muted }}>
            <Text style={styles.strong}>{String(score)}</Text>
            {scoreSuffix}
          </Text>
        </View>
        <Meter percent={score} />
      </View>
      <View style={[styles.paperBox, { flex: 1, paddingVertical: 6, paddingHorizontal: 8 }]}>
        <Txt style={[styles.subheading, { color: COLORS.navy, marginBottom: 2 }]}>{leverLabel}</Txt>
        <Txt style={styles.small}>{member.lever ?? NOTHING_IN_EVIDENCE}</Txt>
      </View>
    </View>
  );
}

function groupNames(names: readonly string[]): ReactNode {
  return names.map((label) => {
    const match = /^(.*) \((absent|recused)\)$/.exec(label);
    return (
      <Text
        key={label}
        style={{
          fontSize: SIZE.body,
          color: COLORS.navy,
          lineHeight: absoluteLineHeight({ fontSize: SIZE.body }),
        }}
      >
        {pdfText(match?.[1] ?? label)}
        {match && <Text style={{ color: COLORS.muted }}>{` · ${match[2] ?? ''}`}</Text>}
      </Text>
    );
  });
}

function WhipSection({ whip }: { whip: ReportWhip }) {
  const dot = (stance: StanceLabel | null) => (stance ? STANCE_COLORS[stance].bar : NOT_VOTING_BAR);
  // A fragment, not one unbreakable block: with a long list the section is taller than a page, and the renderer then
  // squeezes the whole page to fit, so boxes overlap. The parts that must stay whole say so themselves, and the heading
  // keeps itself with the card through minPresenceAhead, which needs the page break before it that a wrapper would hide.
  return (
    <>
      <SectionHeading title="Whip count" note="Server count against the workspace threshold" />
      <View style={styles.card}>
        <View wrap={false}>
          <PanelHeader
            eyebrow="Whip count"
            title={whip.title}
            titleColor={whip.tone === 'positive' ? COLORS.pine : COLORS.brick}
            desc={whip.desc}
            figure={`${String(whip.likely)} / ${String(whip.target)}`}
            caption="counted · target"
          />
          <View style={{ flexDirection: 'row', gap: 6, marginTop: 14 }}>
            {whip.stats.map((stat) => (
              <View
                key={stat.key}
                style={[styles.box, { flex: 1, paddingVertical: 7, paddingHorizontal: 9 }]}
              >
                <Txt style={[styles.subheading, { color: COLORS.muted, marginBottom: 2 }]}>
                  {stat.label}
                </Txt>
                <Txt
                  style={{
                    fontFamily: FONT.jakarta,
                    fontWeight: 700,
                    fontSize: 13,
                    color: COLORS.navy,
                    lineHeight: 1,
                  }}
                >
                  {String(stat.value)}
                </Txt>
              </View>
            ))}
          </View>
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              rowGap: 6,
              marginTop: 8,
            }}
          >
            {whip.groups.map((group) => (
              <View
                key={group.key}
                style={[
                  styles.box,
                  { width: '32.5%', backgroundColor: COLORS.paperSoft, padding: 9, minHeight: 52 },
                ]}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 5,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Dot color={dot(group.stance)} size={5.5} />
                    <Txt style={[styles.strong, { fontSize: SIZE.small }]}>{group.label}</Txt>
                  </View>
                  <Txt
                    style={{
                      fontFamily: FONT.jakarta,
                      fontWeight: 700,
                      fontSize: 10,
                      color: COLORS.navy,
                      lineHeight: 1,
                    }}
                  >
                    {String(group.names.length)}
                  </Txt>
                </View>
                {group.names.length > 0 ? (
                  groupNames(group.names)
                ) : (
                  <Txt style={styles.small}>Nobody</Txt>
                )}
                {group.countsTowardGoal && (
                  <Txt style={{ fontSize: 6.4, fontWeight: 600, color: COLORS.gold, marginTop: 3 }}>
                    Counts toward the block
                  </Txt>
                )}
              </View>
            ))}
          </View>
        </View>

        {whip.flipPath && (
          <View style={{ marginTop: 14 }}>
            <Txt style={styles.subheading}>
              {`Flip path · ${String(whip.flipPath.members.length)} of ${String(whip.flipPath.needed)} needed`}
            </Txt>
            {whip.flipPath.members.length === 0 ? (
              <EmptyBox title={NO_FLIP_PATH.title} body={NO_FLIP_PATH.body} />
            ) : (
              <View style={styles.box}>
                {whip.flipPath.members.map((m, i) => (
                  <RankedRow
                    key={m.name}
                    index={i}
                    member={m}
                    score={m.priority}
                    scoreSuffix=""
                    scoreLabel="Movability"
                    leverLabel="Best lever"
                    first={i === 0}
                  />
                ))}
              </View>
            )}
          </View>
        )}
        <Txt style={styles.footnote}>{whip.footnote}</Txt>
      </View>
    </>
  );
}

function PivotalSection({ pivotal }: { pivotal: NonNullable<SessionReport['pivotal']> }) {
  const count = pivotal.members.length;
  const row = (m: ReportPivotalMember, i: number) => (
    <RankedRow
      key={m.name}
      index={i}
      member={m}
      score={m.priority}
      scoreSuffix=" / 100"
      scoreLabel="Priority"
      leverLabel={pivotal.action}
      first={i === 0}
    />
  );
  // Rows break across pages one whole row at a time; the column header stays with the first (see WhipSection).
  return (
    <>
      <SectionHeading title="Who is pivotal?" note="One-member threshold test" />
      <View style={styles.card}>
        <View wrap={false}>
          <PanelHeader
            eyebrow="Pivotal-voter view"
            title={pivotal.title}
            titleColor={COLORS.navy}
            desc={pivotal.desc}
            figure={String(count)}
            caption={`pivotal ${count === 1 ? 'member' : 'members'}`}
            subcaption="one flip changes the result"
          />
        </View>
        <View style={{ marginTop: 14 }}>
          {count === 0 ? (
            <EmptyBox
              title="There is no marginal one-member meeting in this projection."
              body="Use the member reads below to build or defend a broader coalition."
            />
          ) : (
            <View style={styles.box}>
              <View wrap={false}>
                <View
                  style={{
                    flexDirection: 'row',
                    gap: 12,
                    backgroundColor: COLORS.paper,
                    borderBottomWidth: 0.75,
                    borderBottomColor: COLORS.line,
                    paddingVertical: 6,
                    paddingHorizontal: 11,
                    borderTopLeftRadius: 7,
                    borderTopRightRadius: 7,
                  }}
                >
                  <Txt
                    style={[
                      styles.subheading,
                      { width: '37%', color: COLORS.navy, marginBottom: 0, paddingLeft: 15 },
                    ]}
                  >
                    Member
                  </Txt>
                  <Text style={{ width: '27%', fontSize: SIZE.eyebrow, color: COLORS.navy }}>
                    <Text style={{ fontWeight: 700, letterSpacing: 0.8 }}>PRIORITY </Text>
                    <Text style={{ color: COLORS.muted }}>(movability × pivotality)</Text>
                  </Text>
                  <Txt
                    style={[styles.subheading, { flex: 1, color: COLORS.navy, marginBottom: 0 }]}
                  >
                    {pivotal.action}
                  </Txt>
                </View>
                {pivotal.members.slice(0, 1).map(row)}
              </View>
              {pivotal.members.slice(1).map((m, i) => row(m, i + 1))}
            </View>
          )}
        </View>
        <Txt style={styles.footnote}>{pivotal.footnote}</Txt>
      </View>
    </>
  );
}

function ObjectorsSection({ report }: { report: SessionReport }) {
  // Rows break across pages one whole row at a time (see WhipSection).
  return (
    <>
      <SectionHeading title="Who might object?" note="Consent lens" />
      <View style={styles.card}>
        {report.outcome.detail && (
          <Txt style={[styles.muted, { marginBottom: 10 }]}>{report.outcome.detail}</Txt>
        )}
        {report.objectors.length === 0 ? (
          <EmptyBox
            title="No likely objector appears in this projection."
            body="One objection is still enough to remove the item."
          />
        ) : (
          <View style={styles.box}>
            {report.objectors.map((o, i) => (
              <View
                key={o.name}
                wrap={false}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingVertical: 8,
                  paddingHorizontal: 11,
                  borderTopWidth: i === 0 ? 0 : 0.6,
                  borderTopColor: COLORS.line2,
                }}
              >
                <View style={{ width: '32%', flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                  <Avatar name={o.name} size={18} />
                  <Txt style={[styles.strong, { fontSize: SIZE.bodyLg, fontWeight: 600 }]}>
                    {o.name}
                  </Txt>
                </View>
                <View style={{ width: '20%', flexDirection: 'row' }}>
                  <StancePill stance={o.stance} />
                </View>
                <Txt style={[styles.muted, { flex: 1 }]}>{o.concern ?? NOTHING_IN_EVIDENCE}</Txt>
              </View>
            ))}
          </View>
        )}
      </View>
    </>
  );
}

function DetailBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={[styles.box, { flex: 1, backgroundColor: '#f7f8fa', padding: 9 }]}>
      <Txt style={styles.subheading}>{title}</Txt>
      {children}
    </View>
  );
}

function MemberHeader({ member, children }: { member: ReportMember; children: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
      <Avatar name={member.name} size={23} />
      <View style={{ flex: 1 }}>
        <Txt style={[styles.strong, { fontSize: SIZE.name }]}>{member.name}</Txt>
        <Txt style={styles.small}>{member.district}</Txt>
      </View>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'flex-end',
          gap: 3,
          maxWidth: 300,
        }}
      >
        {children}
      </View>
    </View>
  );
}

function MemberRead({ member, answer }: { member: ReportMember; answer: SimulationAnswer }) {
  return (
    <View style={[styles.card, { padding: 13, marginBottom: 8 }]}>
      <View wrap={false}>
        <MemberHeader member={member}>
          <StancePill stance={answer.stance} />
          <Badge tone="white">{`${answer.confidence} confidence`}</Badge>
          {member.noDirectEvidence ? <Badge tone="amber">No direct evidence</Badge> : null}
          {member.unreviewed ? <Badge tone="amber">Unreviewed draft</Badge> : null}
        </MemberHeader>
        <View style={{ height: 0.75, backgroundColor: COLORS.line2, marginVertical: 10 }} />
        {answer.checks && answer.checks.length > 0 && (
          <View style={{ marginBottom: 8 }}>
            <ChecksCallout checks={answer.checks} />
          </View>
        )}
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <DetailBlock title="In their voice">
            <Txt style={{ fontSize: SIZE.body, color: COLORS.ink }}>{answer.answer}</Txt>
            <Txt style={[styles.small, { fontStyle: 'italic', marginTop: 4 }]}>{NOT_A_QUOTE}</Txt>
          </DetailBlock>
          <DetailBlock title="Top concerns">
            <Bullets items={answer.concerns} />
          </DetailBlock>
          <DetailBlock title="Questions they may ask">
            <Bullets items={answer.questions} />
          </DetailBlock>
          <DetailBlock title="What could move them">
            <Bullets items={answer.levers} />
          </DetailBlock>
        </View>
      </View>
      <View
        wrap={false}
        style={[styles.box, { marginTop: 7, paddingVertical: 8, paddingHorizontal: 10 }]}
      >
        <Text
          style={{
            fontSize: SIZE.body,
            color: COLORS.ink,
            lineHeight: absoluteLineHeight({ fontSize: SIZE.body, lineHeight: 1.5 }),
          }}
        >
          <Text style={styles.strong}>Why this read</Text>
          {pdfText(` · ${answer.reasoning}`)}
        </Text>
      </View>
      <View
        style={[
          styles.paperBox,
          { marginTop: 7, paddingTop: 8, paddingBottom: 3, paddingHorizontal: 10 },
        ]}
      >
        <Txt style={[styles.strong, { fontSize: SIZE.small, marginBottom: 1 }]}>Evidence trace</Txt>
        {answer.citations.length === 0 ? (
          <Txt style={[styles.small, { paddingBottom: 6 }]}>No dossier evidence was cited</Txt>
        ) : (
          <EvidenceList citations={answer.citations} size={SIZE.small} />
        )}
      </View>
    </View>
  );
}

function NotVotingRow({ member }: { member: ReportMember }) {
  const recused = member.participation === 'recused';
  return (
    <View wrap={false} style={[styles.card, { padding: 11, marginBottom: 6 }]}>
      <MemberHeader member={member}>
        <Badge tone="amber">{`${recused ? 'Recused' : 'Absent'} · not counted`}</Badge>
      </MemberHeader>
      <Txt style={[styles.small, { fontStyle: 'italic', marginTop: 6 }]}>
        {`Not simulated: ${recused ? 'recused' : 'absent'} members don’t vote on this item.`}
      </Txt>
    </View>
  );
}

function MemberCard({ member }: { member: ReportMember }) {
  return member.answer ? (
    <MemberRead member={member} answer={member.answer} />
  ) : (
    <NotVotingRow member={member} />
  );
}

function MemberReads({ report }: { report: SessionReport }) {
  // The heading keeps itself with the first card through its own minPresenceAhead. Grouping the two in one unbreakable
  // block clipped the first member's read whenever heading and card together were taller than the room left.
  return (
    <View>
      <SectionHeading
        title="Member-by-member read"
        note={report.consent ? 'Objector lens' : 'Reasoning and sources for each member'}
      />
      {report.members.map((member) => (
        <MemberCard key={member.name} member={member} />
      ))}
    </View>
  );
}

function Outreach({ report }: { report: SessionReport }) {
  const { members, note } = report.outreach;
  return (
    <View wrap={false}>
      <SectionHeading title="First three conversations" note={note} />
      {members.length === 0 ? (
        <EmptyBox title="No voting member is currently ranked for outreach." body="" />
      ) : (
        <View style={{ flexDirection: 'row', gap: 8 }} wrap={false}>
          {members.map((m, i) => (
            <View key={m.name} style={[styles.card, { flex: 1, padding: 12 }]}>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 6,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Txt
                    style={styles.eyebrow}
                  >{`Approach ${String(i + 1)} · Priority ${String(m.priority)}`}</Txt>
                  <Txt style={[styles.displayTitle, { color: COLORS.navy, marginTop: 3 }]}>
                    {m.name}
                  </Txt>
                </View>
                <View
                  style={{
                    width: 19,
                    height: 19,
                    borderRadius: 9.5,
                    backgroundColor: COLORS.navy,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Txt
                    style={{
                      fontFamily: FONT.jakarta,
                      fontWeight: 700,
                      fontSize: 8,
                      color: COLORS.white,
                      lineHeight: 1,
                    }}
                  >
                    {String(i + 1)}
                  </Txt>
                </View>
              </View>
              <View style={{ flexDirection: 'row', marginTop: 7 }}>
                <StancePill stance={m.stance} />
              </View>
              <View style={{ marginTop: 10 }}>
                <Txt style={styles.subheading}>Lead with</Txt>
                <Bullets items={m.levers} />
              </View>
              <View style={{ marginTop: 6 }}>
                <Txt style={styles.subheading}>Avoid</Txt>
                <Txt
                  style={{
                    fontSize: SIZE.body,
                    color: COLORS.brick,
                    backgroundColor: COLORS.brickBg,
                    borderRadius: 7,
                    paddingVertical: 7,
                    paddingHorizontal: 9,
                  }}
                >
                  {m.avoid ?? NOTHING_IN_EVIDENCE}
                </Txt>
              </View>
              <View style={{ marginTop: 9 }}>
                <EvidenceTraceLine citations={m.citations} />
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function AgendaDetails({ report }: { report: SessionReport }) {
  const items = [
    ...report.details,
    { label: 'Threshold', value: `${report.threshold.label} · ${report.threshold.note}` },
    {
      label: 'Attendance',
      value: `${String(report.attendance.present)} present · ${String(report.attendance.absent)} absent · ${String(report.attendance.recused)} recused`,
    },
  ];
  return (
    <View wrap={false}>
      <SectionHeading title="Agenda item" note="As entered for this session" />
      <View style={styles.card} wrap={false}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 9 }} wrap={false}>
          {items.map(({ label, value }) => (
            <View key={label} style={{ width: '25%', paddingRight: 10 }}>
              <Txt style={[styles.subheading, { color: COLORS.muted, marginBottom: 2 }]}>
                {label}
              </Txt>
              <Txt style={{ fontSize: SIZE.body, color: COLORS.navy }}>{value}</Txt>
            </View>
          ))}
        </View>
        <View
          style={{
            marginTop: 11,
            paddingTop: 9,
            borderTopWidth: 0.75,
            borderTopColor: COLORS.line2,
          }}
        >
          <Txt style={[styles.subheading, { color: COLORS.muted, marginBottom: 2 }]}>
            Description
          </Txt>
          <Txt style={{ fontSize: SIZE.body, color: COLORS.ink, lineHeight: 1.5 }}>
            {report.description}
          </Txt>
        </View>
      </View>
    </View>
  );
}

export function SessionReportPdf({ report }: { report: SessionReport }) {
  return (
    <Document
      title={pdfText(`Rehearsal brief — ${report.title}`)}
      author="Seventh Vote"
      subject={pdfText(report.meta)}
      creator="Seventh Vote"
      producer="Seventh Vote"
    >
      <Page size="LETTER" style={styles.page}>
        <PageFooter label={`Seventh Vote · Rehearsal brief · ${report.councilName}`} />
        <StatusLine report={report} />
        <ResultsCard report={report} />
        <NoticesCard notices={report.notices} />
        {report.consent ? (
          <ObjectorsSection report={report} />
        ) : (
          <>
            <TallyCard report={report} />
            {report.whip && <WhipSection whip={report.whip} />}
            {report.pivotal && <PivotalSection pivotal={report.pivotal} />}
          </>
        )}
        <MemberReads report={report} />
        <Outreach report={report} />
        <AgendaDetails report={report} />
        <DisclaimerLine text={report.disclaimer} />
      </Page>
    </Document>
  );
}
