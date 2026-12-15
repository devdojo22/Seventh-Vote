export const METHODOLOGY = {
  intro:
    'The platform’s credibility comes from showing its work: a reviewed dossier goes in, the server drafts each member’s stance from that member’s own evidence and counts the vote under this workspace’s rules, and every rehearsal claim points back to the evidence.',
  steps: [
    {
      id: 'structure',
      title: 'Structure the record',
      body: 'Votes, issue positions, quotes, committee roles, triggers, and persuasion levers become a member dossier.',
    },
    {
      id: 'rule',
      title: 'Apply governing rule',
      body: 'On the server, item type, attendance, recusals, and the requested action set the threshold under this workspace’s vote rules, and each drafted stance is counted against it.',
    },
    {
      id: 'trace',
      title: 'Expose the trace',
      body: 'The interface shows confidence, source links, procedural basis, and data gaps beside every simulated posture.',
    },
  ],
  limits: [
    'Outputs are hypotheses grounded in the public record, not predictions.',
    'Low-confidence records default to undecided rather than manufacturing certainty.',
    'Simulated answers are rehearsal language, never quotes: no member is given invented words, and every claim cites the member’s own dossier evidence.',
  ],
  consentLimit:
    'Consent-routed items use an objection-risk lens because any one member may pull an item from consent.',
  roadmap: [
    {
      id: 'rag',
      title: 'Full-record RAG pipeline',
      body: 'Ingest complete meeting transcripts, minutes, agendas, and recorded votes.',
    },
    {
      id: 'vault',
      title: 'Private executive layer',
      body: 'Add a single-tenant vault for curated notes and interview material, separated from public data.',
    },
    {
      id: 'agenda',
      title: 'Live agenda ingestion',
      body: 'Turn newly published agenda items into prepared simulations with fresh citations.',
    },
    {
      id: 'multi-city',
      title: 'Multi-city engine',
      body: 'Swap the municipal dossier dataset while retaining the explainable simulator.',
    },
  ],
} as const;
