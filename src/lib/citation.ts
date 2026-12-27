export interface SourceSpan {
  startLine: number;
  endLine: number;
  charStart?: number;
  charEnd?: number;
}

/**
 * A chunk cut out of a single over-cap line keeps that line's number and
 * carries the character offsets it holds, so a citation names both. Every
 * other chunk covers whole lines.
 */
export function formatSourceSpan(span: SourceSpan): string {
  if (span.charStart !== undefined && span.charEnd !== undefined) {
    return `line ${span.startLine} (chars ${span.charStart}-${span.charEnd})`;
  }
  return `lines ${span.startLine}-${span.endLine}`;
}

/** The same span as a citation label for the interface. */
export function formatSourceSpanLabel(span: SourceSpan): string {
  if (span.charStart !== undefined && span.charEnd !== undefined) {
    return `Line ${span.startLine} (chars ${span.charStart}–${span.charEnd})`;
  }
  return `Lines ${span.startLine}–${span.endLine}`;
}
