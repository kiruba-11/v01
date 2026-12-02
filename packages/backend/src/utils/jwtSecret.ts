export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || secret === 'change-me-in-production' || secret === 'secret') {
    throw new Error('Set JWT_SECRET to a unique signing secret before starting SourcePilot');
  }
  return secret;
}
