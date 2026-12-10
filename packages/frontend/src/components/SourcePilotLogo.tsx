export default function SourcePilotLogo({ alt = '' }: { alt?: string }) {
  return <span className="sourcepilot-logo" role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={!alt} />;
}
