"""The Solidity sources as the guards that read them as text see them: which
files are production code, and a file's text with its comments and string
literals blanked. Imported by scripts/list-functions-without-event.py,
scripts/list-natspec-gaps.py, scripts/lint-token-ops.sh and
scripts/check-solc-0839-bugs.sh."""
import glob


def sources(root):
    """Every .sol file under root/src but the mocks and the fuzzing harnesses, sorted."""
    return sorted(f for f in glob.glob(root + '/src/**/*.sol', recursive=True)
                  if '/mocks/' not in f and '/echidna/' not in f)


def strip(text):
    """Blank comments and string literals, keeping every offset and newline."""
    out, i, n = list(text), 0, len(text)
    while i < n:
        if text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            for k in range(i, j): out[k] = " "
            i = j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            for k in range(i, j):
                if out[k] != "\n": out[k] = " "
            i = j
        elif text[i] in "\"'":
            q, j = text[i], i + 1
            while j < n and text[j] != q:
                j += 2 if text[j] == "\\" else 1
            for k in range(i + 1, min(j, n)): out[k] = " "
            i = j + 1
        else:
            i += 1
    return "".join(out)
