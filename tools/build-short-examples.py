"""Select short, unchanged examples from Tatoeba's English detailed TSV.

Run with python tools/build-short-examples.py eng_sentences_detailed.tsv
after decompressing the English download at https://tatoeba.org/en/downloads.
The shipped selection uses the 2026-12-19 dump (compressed SHA256
78882e1309849bc7e58f3a5e3528588a64d51eb868f670a0ad04e11cf4b4fc62).
"""
from collections import Counter
from pathlib import Path
import re
import sys

OUTPUT = Path(__file__).resolve().parents[1] / 'vendor/examples/short-en.txt'
HEADER = """# English sentences from Tatoeba (https://tatoeba.org), CC BY 2.0 FR
# https://creativecommons.org/licenses/by/2.0/fr/
# Unmodified selections. Each line credits the original contributor.
# https://tatoeba.org/en/sentences/show/{id}  |  id<TAB>author<TAB>sentence
"""
# Keep single sentences with simple punctuation and avoid sensitive topics.
LINE = re.compile(r"[A-Z][a-zA-Z'-]*(?: [a-zA-Z]+(?:['-][a-zA-Z]+)*){2,9}[.?!]")
SKIP = re.compile(
    r"\b(?:ass|asses|meth|rape|rapes|cock|cocks|shot|shots|gun|guns|god|gods|dead|drug|drugs|heroin|hate|hates|hell|jerk|jerks|suck|dumb|prick|pussy|horny|negro|cunt|boobs?|tits?|blowjobs?|erotic|anal)\b|"
    r"fuck|bullshit|chickenshit|apeshit|enshitt|"
    r"\b(?:asshole|bastard|bitch|bullshit|crap|damn|dick|fuck|piss|shit|slut|whore|sex|porn|naked|nude|"
    r"breast|penis|vagina|masturbat|erecti|prostitut|orgasm|condom|aborti|rapist|raped|molest|"
    r"racis|nigg|fagg|retard|idiot|moron|stupid|ugly|nazi|hitler|terroris|suicid|kill|murder|"
    r"stabb|blood|shoot|bomb|tortur|abuse|violence|death|drunk|cocaine|"
    r"alcohol|cigarette|smok|slave|jesus|muslim|jew|islam|christian|trump|tatoeba)\w*\b"
)
COMMON_NAMES = {'tom', 'mary', 'sami', 'layla', 'fadil', 'mennad', 'baya', 'dan', 'john', 'ziri', 'rima'}


def candidates(path):
    with path.open(encoding='utf-8') as source:
        for row in source:
            sid, lang, sentence, author, *_ = row.split('\t')
            if (lang != 'eng' or not sid.isdigit() or author in ('', r'\N') or
                    len(sentence) > 72 or not LINE.fullmatch(sentence)):
                continue
            words = sentence[:-1].lower().split()
            if not SKIP.search(sentence.lower()):
                yield sid, author, sentence, words


def select(path):
    # Rank the context around a word by how often those words occur in this corpus.
    freq = Counter(w for *_, words in candidates(path) for w in words)
    # Include useful everyday senses and phrasal verbs that word frequency alone misses.
    preferred = [60299, 5995276, 8594620, 4317575, 1098565, 10031729, 10340787,
                 535142, 378502, 261849, 5948248, 2377504, 1392525, 321680, 5860815,
                 2915186, 274213, 1504616, 4132550, 20604, 18097, 29764, 24422, 22430,
                 17632, 15825, 5186109, 9952795, 11150784]
    first = {str(sid): i - len(preferred) for i, sid in enumerate(preferred)}
    selected = {}
    best = {}
    for sid, author, sentence, words in candidates(path):
        if sid in first:
            selected[sentence] = (first[sid], sid, author)
        cost = [max(0, 14 - freq[w].bit_length()) + 2 * (w in COMMON_NAMES) for w in words]
        original = sentence.split()
        base = (sum(cost) + 2 * abs(len(words) - 6) + (sentence[-1] != '.') * 3
                + 3 * (len(words) - len(set(words))) + len(sentence) / 12)
        for i, w in enumerate(words):
            if (freq[w] < 3 or w in COMMON_NAMES or not w.isalpha() or
                    (i and original[i][0].isupper() and w != 'i')):
                continue
            chosen = best.setdefault(w, [])
            score = base - cost[i]
            if len(chosen) < 2 or score < chosen[-1][0]:
                chosen.append((score, sid, author, sentence))
                chosen.sort()
                del chosen[2:]
    for choices in best.values():
        for score, sid, author, sentence in choices:
            if sentence not in selected or score < selected[sentence][0]:
                selected[sentence] = (score, sid, author)
    return sorted((score, int(sid), author, text) for text, (score, sid, author) in selected.items())


if __name__ == '__main__':
    rows = select(Path(sys.argv[1]))
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT.open('w', encoding='utf-8') as out:
        out.write(HEADER)
        for _, sid, author, text in rows:
            out.write(f'{sid}\t{author}\t{text}\n')
    print(f'{len(rows)} sentences, {OUTPUT.stat().st_size:,} bytes')
