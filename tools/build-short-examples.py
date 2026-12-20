"""Select contextual and short examples from Tatoeba's English detailed TSV.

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


def candidates(path, pattern=LINE, max_chars=72):
    with path.open(encoding='utf-8') as source:
        for row in source:
            sid, lang, sentence, author, *_ = row.split('\t')
            if (lang != 'eng' or not sid.isdigit() or author in ('', r'\N') or
                    len(sentence) > max_chars or not pattern.fullmatch(sentence)):
                continue
            words = sentence[:-1].lower().replace(',', '').split()
            if not SKIP.search(sentence.lower()):
                yield sid, author, sentence, words


def short_examples(path):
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


# Sentences with an extra detail or a second clause, still short enough for a phone.
CONTEXT_LINE = re.compile(r"[A-Z][a-zA-Z'-]*,?(?: [a-zA-Z]+(?:['-][a-zA-Z]+)*,?){6,13} [a-zA-Z]+(?:['-][a-zA-Z]+)*[.?!]")
CONNECTORS = set('because when whenever while until if unless although since before after once whereas which whose who despite'.split())


def contextual(path, short):
    # Use familiar supporting vocabulary around the less familiar target.
    frequency = Counter(w for _, _, _, text in short for w in text[:-1].lower().split())
    best = {}
    counts = Counter()
    # Illustrative examples for common words and phrases, in reading order.
    preferred = [12242392, 6025149, 47556, 4264458, 881626, 56221, 10171151, 43917,
                 2985287, 6765536, 271158, 519453, 11164916, 8741032, 2455956, 13848711,
                 2662586, 14011666, 11744178, 9166002, 8985188, 9025758, 252062, 3695303,
                 13219737, 8566373, 27591, 741168, 508251, 4121161, 11617896, 12549983,
                 11744119, 7544767, 10168251, 11570884, 2042738, 14051796, 2464834]
    first = {str(sid): i - len(preferred) - 10 for i, sid in enumerate(preferred)}
    chosen = {}
    for sid, author, text, words in candidates(path, CONTEXT_LINE, 104):
        if len(text) < 34 or text.count(',') > 2:
            continue
        if sid in first:
            chosen[text] = (first[sid], int(sid), author, text)
        tokens = text.split()
        distinct = set(words)
        costs = [max(0, 6 - frequency[w].bit_length()) for w in words]
        clause = not CONNECTORS.isdisjoint(distinct)
        base = (sum(costs) + 2 * abs(len(words) - 11) + 3 * (len(words) - len(distinct))
                + 5 * len(COMMON_NAMES.intersection(distinct)) + 3 * (text[-1] != '.')
                + abs(len(text) - 62) / 8 - 9 * clause)
        for i, w in enumerate(words):
            if not w.isalpha() or w in COMMON_NAMES or (i and tokens[i][0].isupper() and w != 'i'):
                continue
            counts[w] += 1
            choices = best.setdefault(w, [])
            score = base - costs[i]
            if len(choices) < 2 or score < choices[-1][0]:
                choices.append((score, int(sid), author, text))
                choices.sort()
                del choices[2:]
    # Keep one example per term, plus an alternative for more common words.
    for word, options in best.items():
        if counts[word] < 3 and word not in frequency:
            continue
        for entry in options[:2 if counts[word] >= 30 else 1]:
            if entry[3] not in chosen or entry < chosen[entry[3]]:
                chosen[entry[3]] = entry
    return sorted(chosen.values())


def select(path):
    short = short_examples(path)
    # Keep the complete previous collection and its credits for saved examples.
    # Append it after the new choices, omitting repetitions of the same sentence.
    existing = {row[3] for row in short}
    return [row for row in contextual(path, short) if row[3] not in existing] + short


if __name__ == '__main__':
    rows = select(Path(sys.argv[1]))
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT.open('w', encoding='utf-8') as out:
        out.write(HEADER)
        for _, sid, author, text in rows:
            out.write(f'{sid}\t{author}\t{text}\n')
    print(f'{len(rows)} sentences, {OUTPUT.stat().st_size:,} bytes')
