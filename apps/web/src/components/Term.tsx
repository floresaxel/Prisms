/**
 * A word in the language profile's vocabulary, dropped into JSX text:
 * `<h1><Term of={(t) => t.project.many} /></h1>` reads "Projects", or "Epics" in
 * the Scrum profile. It re-renders on its own when the profile changes.
 */
import { useTerms, type Terms } from '../terms';

export function Term({ of }: { of: (t: Terms) => string }) {
  return <>{of(useTerms())}</>;
}
