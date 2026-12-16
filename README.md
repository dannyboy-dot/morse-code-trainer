# Morse Code Trainer

A small, dependency-free web app for learning Morse code by ear. Open `index.html` in a browser and start practising. No build step, no server needed.

## Features

- **Learn**: a reference chart of letters, numbers and punctuation. Tap any character to hear it. A bar under each one shows your recent copy accuracy.
- **Trainer**: get familiar with letters A–Z, numbers 0–9, both, or short words. Each one is shown and played, with every dit and dah lighting up as it sounds, then the guide disappears and you send it from memory. A mistake shows it again. Go in order or in random order; the scoreboard counts how many you got right first time in the round.
- **Send**: practise sending. Two ways to key:
  - **Hold key**: a straight key. Hold <kbd>Space</kbd> or the on-screen button (works on touch screens). The decoder adapts to your rhythm.
  - **Dit & dah buttons**: tap a dit button and a dah button (or <kbd>←</kbd> <kbd>→</kbd>) to build each letter, with no timing needed. A letter is accepted as soon as it matches the target, or tap *Next letter* (<kbd>Enter</kbd>).

  Practise words, numbers, or both. A target shows the pattern for the next letter. You get one attempt per word: a single wrong letter means starting the word again from the first letter. Switch on free keying to send anything (with undo). Untick *Show guide* to practise without the dit-dah patterns (this also applies to Sentences).
- **Sentences**: send a whole sentence. Choose everyday or military messages, or both. Military messages use radio prowords (ROGER, WILCO, OVER, OUT), phonetic call signs, 24-hour times and grid references ("BRAVO COMPANY HOLD POSITION UNTIL 0600"). Sentences come in a random order: half from a list of everyday sentences, half built fresh from templates ("I SAW 7 BIRDS IN THE TREE", "THE TRAIN LEAVES AT 9"), so they always make sense and get your speed in words per minute. The clock starts on your first dit or dah and stops on your last; WPM uses the PARIS standard (50 dit-units per word). A mistake means sending that word again, and the clock keeps running. Your last, best and average speeds and recent sentences are kept.
- **Listen**: Koch-method copy practice. Start with two characters (K, M) at full speed and add one more whenever you reach 90% accuracy over your last 20 tries. Characters you get wrong come up more often. Three modes:
  - single characters (press the key or tap the on-screen button)
  - random groups of five
  - words built from the characters you know
- **Translate**: text to Morse and Morse to text, detected automatically, with playback that highlights each character as it sounds.

## Sound settings

| Setting | What it does |
| --- | --- |
| Character speed | How fast each character is sent (WPM, PARIS standard) |
| Effective speed | Farnsworth spacing: stretches the gaps between characters while keeping the characters themselves fast |
| Tone | Sidetone pitch in Hz |
| Volume | Output level |

Settings and per-character progress are saved in your browser's `localStorage`.

**No sound?** Use the *Test sound* button in the Sound panel. Browsers only start audio after you tap or click. On iPhone the app asks for media playback so it works with the silent switch on (iOS 17+). On older iOS, turn off silent mode.

## Keyboard shortcuts

| Where | Key | Action |
| --- | --- | --- |
| Listen | any character | answer (single-character mode) |
| Listen | <kbd>Enter</kbd> | replay (single-character mode) / check or next (groups and words) |
| Listen | <kbd>Esc</kbd> | stop |
| Send (hold key) | <kbd>Space</kbd> | key down / up |
| Send (buttons) | <kbd>←</kbd> / <kbd>→</kbd> | dit / dah |
| Send (buttons) | <kbd>Enter</kbd> | next letter |
| Send (free keying) | <kbd>Backspace</kbd> | undo the last letter |

## Running locally

Open `index.html` directly, or serve the folder:

```bash
python3 -m http.server 8000
```

then visit http://localhost:8000.
