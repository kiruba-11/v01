import tempfile
import unittest
import wave
from pathlib import Path

from studio_narrator import Narrator, cache_key, split_sentences


class FakeKokoro:
    def __init__(self):
        self.calls = []

    def create(self, text, *, voice, speed, lang):
        self.calls.append((text, voice, speed, lang))
        return [0.2, -0.4] * 3000, 24_000


class NarratorTest(unittest.TestCase):
    def test_sentence_splitter_preserves_punctuation_and_decimals(self):
        self.assertEqual(split_sentences("  At 1.5 volts.\n Does it work? Yes!"), [
            "At 1.5 volts.", "Does it work?", "Yes!",
        ])

    def test_stable_cache_identity(self):
        args = ("Hello.", "af_sarah", 1, "en-us", "model-v1")
        self.assertEqual(cache_key(*args), cache_key(*args))
        for index, value in enumerate(("Bye.", "af_bella", 1.1, "en-gb", "model-v2")):
            modified = list(args)
            modified[index] = value
            self.assertNotEqual(cache_key(*args), cache_key(*modified))

    def test_sample_clock_and_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            model = folder / "model"
            voices = folder / "voices"
            model.touch()
            voices.touch()
            backend = FakeKokoro()
            narrator = Narrator(model, voices, "af_sarah", 1, "en-us", folder / "cache", backend=backend)
            audio = folder / "out.wav"
            result = narrator.render(["First. Second. Third."], audio)
            self.assertEqual(result["timeline"], [
                {"text": "First.", "start": 0, "end": 0.25, "speaker": 0},
                {"text": "Second.", "start": 0.5, "end": 0.75, "speaker": 0},
                {"text": "Third.", "start": 1, "end": 1.25, "speaker": 0},
            ])
            with wave.open(str(audio), "rb") as wav:
                self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getnframes()), (24_000, 1, 30_000))
                wav.setpos(6000)
                self.assertEqual(wav.readframes(6000), bytes(12000))
            narrator.render(["First. Second. Third."], audio)
            self.assertEqual(len(backend.calls), 3)
            self.assertEqual(backend.calls[0], ("First.", "af_sarah", 1, "en-us"))
            self.assertIsInstance(backend.calls[0][2], float)
            dialogue = narrator.render(
                [{"text": "First.", "speaker": 0}, {"text": "First.", "speaker": 1}], audio,
                voices=["af_sarah", "am_adam"], envelope=True,
            )
            self.assertEqual(backend.calls[-1][1], "am_adam")
            self.assertEqual(dialogue["timeline"][1]["speaker"], 1)
            self.assertGreater(dialogue["rms"][0], 0)
            self.assertEqual(dialogue["rms"][7], 0)
            with self.assertRaisesRegex(ValueError, "between"):
                Narrator(model, voices, "af_sarah", 2.1, "en-us", folder / "cache", backend=backend)
            with self.assertRaisesRegex(ValueError, "model file"):
                Narrator(folder / "missing", voices, "af_sarah", 1, "en-us", folder / "cache", backend=backend)


if __name__ == "__main__":
    unittest.main()
