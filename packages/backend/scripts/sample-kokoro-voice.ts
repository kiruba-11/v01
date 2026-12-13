import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { kokoroVoiceOptions, narrateVideo } from '../src/services/studioKokoro.js';
import { sceneSchema } from '../src/services/studioMediaTypes.js';

const { values } = parseArgs({ options: {
  voice: { type: 'string' },
  text: { type: 'string', default: 'Welcome to SourcePilot. Here is a short sample of this narration voice.' },
  output: { type: 'string', default: 'voice-sample.wav' },
  list: { type: 'boolean' },
} });
const voices = kokoroVoiceOptions();
if (!voices.length) throw new Error('Set the Kokoro model, voices file, default voice, and language before generating samples.');
if (values.list) {
  console.log(voices.join('\n'));
} else {
  const scene = sceneSchema.parse({
    title: 'Voice sample', visual: 'Voice sample', labels: ['Voice'], duration: 5,
    turns: [{ speaker: 0, text: values.text }],
  });
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-voice-'));
  try {
    await narrateVideo([scene], temp, temp, AbortSignal.timeout(120_000), false, { voice: values.voice });
    const output = path.resolve(values.output);
    await fs.copyFile(path.join(temp, 'kokoro-0.wav'), output, constants.COPYFILE_EXCL);
    console.log(output);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
