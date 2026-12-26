import { engineMarks } from './engineMarks';

/** A search engine's own mark; one that brings none is its first letter on plain grey. */
export const EngineMark = ({ id, name }: { id: string; name: string }) => engineMarks[id] ? <span className="sx-engine" aria-hidden="true" dangerouslySetInnerHTML={{ __html: engineMarks[id]! }} /> : <span className="sx-engine" data-letter="" aria-hidden="true">{[...name][0]?.toLocaleUpperCase()}</span>;
