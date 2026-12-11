"""Render sentence-timed Kokoro narration for the Studio video worker."""

from array import array
from hashlib import sha256
from importlib.metadata import version
import json
import math
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
import wave

RATE = 24_000
PAUSE = RATE // 4


def split_sentences(text):
    normalized = " ".join(text.split())
    return [part for part in re.split(r'(?<=[.!?。！？])\s+|(?<=[。！？])', normalized) if part]


def cache_key(text, voice, speed, lang, model_version):
    value = [text, voice, float(speed), lang, model_version]
    return sha256(json.dumps(value, ensure_ascii=False).encode()).hexdigest()


def file_digest(path):
    with path.open("rb") as stream:
        return sha256_stream(stream)


def sha256_stream(stream):
    digest = sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


class Narrator:
    def __init__(self, model_path, voices_path, voice, speed, lang, cache,
                 backend=None, splitter=split_sentences):
        self.model_path = Path(model_path)
        self.voices_path = Path(voices_path)
        if not self.model_path.is_file() or not self.voices_path.is_file():
            raise ValueError("Kokoro requires a model file and a voices file.")
        if not math.isfinite(speed) or not 0.5 <= speed <= 2:
            raise ValueError("Kokoro speed must be between 0.5 and 2.")
        self.voice, self.speed, self.lang = voice, float(speed), lang
        self.model_version = [
            file_digest(self.model_path), file_digest(self.voices_path),
            version("kokoro-onnx") if backend is None else "test",
        ]
        self.backend = backend
        self.splitter = splitter
        self.cache = Path(cache)
        self.cache.mkdir(parents=True, exist_ok=True)

    def sentence(self, text):
        key = cache_key(text, self.voice, self.speed, self.lang, self.model_version)
        cached = self.cache / (key + ".pcm")
        try:
            pcm = cached.read_bytes()
            if pcm and len(pcm) % 2 == 0:
                return pcm
        except FileNotFoundError:
            pass
        if self.backend is None:
            from kokoro_onnx import Kokoro
            self.backend = Kokoro(str(self.model_path), str(self.voices_path))
        samples, rate = self.backend.create(text, voice=self.voice, speed=self.speed, lang=self.lang)
        if rate != RATE or len(samples) == 0:
            raise ValueError("Kokoro must return nonempty 24 kHz audio.")
        peak = float(max(abs(sample) for sample in samples))
        if not math.isfinite(peak) or peak <= 0:
            raise ValueError("Kokoro returned invalid or silent audio.")
        pcm = array("h", (round(float(sample) / peak * 29_490) for sample in samples))
        if sys.byteorder != "little":
            pcm.byteswap()
        data = pcm.tobytes()
        with NamedTemporaryFile(dir=self.cache, delete=False) as temp:
            temporary = Path(temp.name)
            try:
                temp.write(data)
                temp.close()
                os.replace(temporary, cached)
            finally:
                temporary.unlink(missing_ok=True)
        return data

    def render(self, texts, output, trailing_pause=False):
        sentences = [sentence for text in texts for sentence in self.splitter(text)]
        timeline = []
        offset = 0
        with wave.open(str(output), "wb") as wav:
            wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            for index, sentence in enumerate(sentences):
                if index:
                    wav.writeframesraw(bytes(PAUSE * 2))
                    offset += PAUSE
                pcm = self.sentence(sentence)
                start = offset
                offset += len(pcm) // 2
                wav.writeframesraw(pcm)
                timeline.append({"text": sentence, "start": start / RATE, "end": offset / RATE})
            # Keep the scene at least one second long and align its audio to a 24 fps frame.
            frame = RATE // 24
            padded = max(RATE, math.ceil((offset + (PAUSE if trailing_pause and sentences else 0)) / frame) * frame)
            wav.writeframesraw(bytes((padded - offset) * 2))
        return {"duration": padded / RATE, "timeline": timeline}


def main():
    spec = json.load(sys.stdin)
    narrator = Narrator(**spec["config"])
    result = [
        narrator.render(texts, f"kokoro-{index}.wav", trailing_pause=index < len(spec["scenes"]) - 1)
        for index, texts in enumerate(spec["scenes"])
    ]
    Path("kokoro-timeline.json").write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    main()
