import { Sparkles } from 'lucide-react';

export const ARIVU_IDENTITY = 'Arivu';

export default function ArivuIdentity() {
  return <div className="arivu-identity">
    <div><Sparkles size={17} aria-hidden="true" /> <strong>{ARIVU_IDENTITY}</strong></div>
    <p className="work-muted">Future SourcePilot model. Chat uses the currently configured provider.</p>
  </div>;
}
