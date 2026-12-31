#!/usr/bin/env python3
"""list-functions-without-event.py: list every external or public function
under src/ (mocks and fuzzing harnesses excluded) that changes state and whose
transaction emits no event. It is the check the row "State Changes Trigger
Events" of docs/SHIP_READINESS.md asks for.

    python3 scripts/list-functions-without-event.py [root]     exit 1 when one is listed

A function is taken to change state unless it is declared view or pure. Its
transaction emits when its own body emits, when an internal function it calls
in the same file does, or when it calls a function of another contract under
src/ that this check has found to emit (the swap coordinator's
`swapAndCommit` emits through `FigaroCore.commit`). The check reads the source
as text: it says that an emit stands on the function's path, not that every
branch reaches one. A branch that reverts changes no state.
"""
import glob, re, sys

root = sys.argv[1] if len(sys.argv) > 1 else '.'
files = sorted(f for f in glob.glob(root + '/src/**/*.sol', recursive=True) if '/mocks/' not in f and '/echidna/' not in f)

def functions(path):
    """Each function of the file with a body: its name, whether it is a
    state-changing entry point, and its body without comments."""
    text = re.sub(r'/\*.*?\*/', '', re.sub(r'//[^\n]*', '', open(path).read()), flags=re.S)
    out = []
    for m in re.finditer(r'function\s+(\w+)\s*\([^)]*\)([^{;]*)\{', text):
        i, depth = m.end(), 1
        while depth and i < len(text):
            depth += (text[i] == '{') - (text[i] == '}')
            i += 1
        modifiers = m.group(2)
        entry = bool(re.search(r'\b(external|public)\b', modifiers)) and not re.search(r'\b(view|pure)\b', modifiers)
        out.append((m.group(1), entry, text[m.end():i]))
    return out

per_file = {f: functions(f) for f in files}

def emits_in_file(path):
    """The functions of the file whose body, or an internal function it calls, emits."""
    bodies = {name: body for name, _, body in per_file[path]}
    emitting = {name for name, body in bodies.items() if re.search(r'\bemit\s', body)}
    grew = True
    while grew:
        grew = False
        for name, body in bodies.items():
            if name not in emitting and any(re.search(r'(?<![.\w])' + re.escape(other) + r'\s*\(', body) for other in emitting):
                emitting.add(name)
                grew = True
    return emitting

emitting = {f: emits_in_file(f) for f in files}
entries = [(f, name, body) for f in files for name, entry, body in per_file[f] if entry]
passing = {(f, name) for f, name, _ in entries if name in emitting[f]}
grew = True
while grew:
    grew = False
    for f, name, body in entries:
        if (f, name) in passing:
            continue
        reach = [body] + [b for n, _, b in per_file[f] if re.search(r'(?<![.\w])' + re.escape(n) + r'\s*\(', body)]
        if any(re.search(r'\.\s*' + re.escape(other) + r'\s*\(', part) for part in reach for g, other in passing if g != f):
            passing.add((f, name))
            grew = True

missing = [(f, name) for f, name, _ in entries if (f, name) not in passing]
for f, name in missing:
    print(f"{f[len(root) + 1:]}: {name} changes state and no event stands on its path")
print(f"{len(entries)} state-changing functions read in {len(files)} files; {len(missing)} without an event")
sys.exit(1 if missing else 0)
