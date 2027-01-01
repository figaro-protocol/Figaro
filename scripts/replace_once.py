"""The one step of making a mutant: a text that stands exactly once in a source
is replaced. Imported by scripts/test-formal-mutants.py and
scripts/test-certora-mutants.sh."""


def replace_once(src, old, new):
    """`src` with `old` replaced by `new`; ValueError, naming the count, when
    `old` does not stand in `src` exactly once."""
    count = src.count(old)
    if count != 1:
        raise ValueError(f"its text stands {count} times, not once")
    return src.replace(old, new)
