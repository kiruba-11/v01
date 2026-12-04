import { Router } from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import rateLimit from 'express-rate-limit';
import { authenticateToken } from '../middleware/auth.js';
import { isSpeechProvider, speechCapabilities, speechProviderIds, writeSpeech } from '../services/speechProviders.js';
import { probeMedia } from '../services/studioProcess.js';

const router = Router();
router.use(authenticateToken);

router.get('/', (_req, res) => {
  res.json({
    active: speechCapabilities()?.provider ?? null,
    providers: speechProviderIds.flatMap(provider => speechCapabilities(provider) ?? []),
  });
});

router.post('/check', rateLimit({ windowMs: 60000, max: 8 }), async (req, res) => {
  const provider = req.body?.provider;
  const speech = isSpeechProvider(provider) && speechCapabilities(provider);
  if (!speech) {
    res.status(400).json({ error: 'Choose a speech provider configured on the server.' });
    return;
  }
  const voice = speech.voices.find(item => item.id === (req.body.voice || speech.defaultVoice));
  if (!voice) {
    res.status(400).json({ error: 'Choose a voice listed for this provider.' });
    return;
  }
  let directory: string | undefined;
  try {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-speech-check-'));
    const file = path.join(directory, 'speech.' + speech.format);
    const signal = AbortSignal.timeout(15000);
    await writeSpeech(file, { provider, voice: voice.id, language: voice.language, text: voice.language === 'Hindi' ? 'नमस्ते।' : 'SourcePilot.', signal });
    const media = await probeMedia(file, signal);
    if (!(media.duration > 0 && media.streams.some(stream => stream.codec_type === 'audio'))) {
      throw new Error('The speech provider did not return playable audio.');
    }
    res.json({ status: 'connected' });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    res.status(503).json({ error: /ENOENT.*ffprobe/i.test(message) ? 'Install ffprobe on the server to validate speech.' :
      /timed out|aborted/i.test(message) ? 'The speech check timed out. Check the speech service and try again.' :
        message.startsWith('Speech ') || message.startsWith('The speech') || message.startsWith('Cannot reach')
          ? message : 'Speech check failed. Verify the configured endpoint, voice, and server storage.' });
  } finally {
    if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
});

export default router;
