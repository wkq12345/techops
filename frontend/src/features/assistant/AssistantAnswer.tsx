interface Source {
  id: number; title: string; publisher: string; url: string; version: string; heading: string; page: number | null
  content?: string
  related_hardware: Array<{ id: number; name: string; manufacturer: string }>
}

export interface Answer {
  status: 'answered' | 'retrieval_only' | 'insufficient_evidence' | 'provider_unavailable'
  claims: Array<{ text: string; citation: Source }>
  sources: Source[]
  reason?: string
}

export function answerText(answer: Answer) {
  return [...answer.claims.map(({ text, citation }) => text + '\n' + citation.title + ' ' + citation.url),
    ...answer.sources.map(source => source.title + ' ' + source.url)].join('\n\n')
}

function SourceLink({ source }: { source: Source }) {
  return <div className="assistant-source">
    {source.url.startsWith('https://') ? <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a> : <span>{source.title}</span>}
    <small>{[source.publisher, source.version, source.heading, source.page && 'p. ' + source.page].filter(Boolean).join(' · ')}</small>
    {source.related_hardware?.length > 0 && <small>Related hardware · {source.related_hardware.map(item => item.name).join(', ')}</small>}
  </div>
}

export function AssistantAnswer({ answer, repair }: { answer: Answer; repair: boolean }) {
  if (answer.status === 'insufficient_evidence') return <p role="status">The knowledge base has insufficient evidence. Include the exact model when you can.</p>
  if (answer.status === 'provider_unavailable') return <p role="status">Answer generation is temporarily unavailable.</p>
  return <>
    {repair && <p className="alert alert-warning">Reference guidance. Confirm findings independently before updating the repair ticket.</p>}
    {answer.status === 'retrieval_only' ? <>
      <p role="status">{answer.reason === 'compatibility_check_required'
        ? 'Use Compatibility Check with the exact components for a decision. These sources provide technical context.'
        : answer.reason === 'insufficient_claim_coverage' ? 'The retrieved sources do not cover every part of the question.'
          : answer.reason === 'conflicting_sources' ? 'The retrieved sources disagree. Review the model and source versions.'
            : answer.reason === 'citation_validation_failed' ? 'The proposed answer could not be verified. Review these sources.'
              : 'Answer generation is unavailable. These sources may help.'}</p>
      <ul className="ai-assist-results">{answer.sources.map(source => <li key={source.id} className="ai-assist-card">
        <SourceLink source={source} /><p>{source.content}</p>
      </li>)}</ul>
    </> : <>
      <h4>Generated answer with supporting documentation</h4>
      <ul className="ai-assist-results">{answer.claims.map(({ text, citation }, index) => <li key={index} className="ai-assist-card">
        <p>{text}</p><SourceLink source={citation} />
      </li>)}</ul>
    </>}
  </>
}
