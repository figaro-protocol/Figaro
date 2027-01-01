#!/usr/bin/env python3
"""list-functions-without-event.py: list every external or public function
under src/ (mocks and fuzzing harnesses excluded), `receive` and `fallback`
included, that changes state and whose transaction emits no event. It is the
check the row "State Changes Trigger Events" of docs/SHIP_READINESS.md asks
for.

    python3 scripts/list-functions-without-event.py [root]       exit 1 when one is listed
    python3 scripts/list-functions-without-event.py --self-test  prove it fires and stays quiet

A function is taken to change state unless it is declared view or pure. Its
transaction emits when its own body emits, when a function it calls in the same
file does, when an internal function it calls in a file its own file imports
does (`FigaroCore.commit` emits through `_emitCommitted` of `OrderEvents.sol`),
or when it calls a function of another contract under src/ that this
check has found to emit (the swap coordinator's `swapAndCommit` emits through
`FigaroCore.commit`). A function with a `return` statement that ends before the
first such point is taken not to emit. Each overload is read on its own, and a
call is matched to the overloads that take its number of arguments: all of them
must emit.

The check reads the source as text, not as a parser does. It does not see:
a branch that skips the emit without a `return` (an `if` around it, a `return`
in assembly); which of two overloads with the same number of arguments a call
reaches, so it asks both to emit; two contracts of one file that declare the
same name, which it reads as overloads; the type of the contract an outside
call goes to, which it matches by name and number of arguments; and an emit
reached through a modifier, an inherited function of a file its own file does
not import itself, or a call with options in braces, which it reports as missing. A branch that reverts
changes no state.
"""
import os, re, sys, tempfile

sys.dont_write_bytecode = True
from solidity_sources import sources, strip

def close(text, i):
    """From the bracket opened just before `i`: the index after the one that
    closes it, and the number of comma-separated items between them."""
    depth, commas, start = 1, 0, i
    while depth and i < len(text):
        depth += (text[i] in '([{') - (text[i] in ')]}')
        commas += depth == 1 and text[i] == ','
        i += 1
    return i, commas + 1 if text[start:i - 1].strip() else 0

def functions(path):
    """Each function of the file with a body: its name, its number of
    parameters, whether it is a state-changing entry point, and its body without
    comments."""
    text = strip(open(path).read())
    out = []
    for m in re.finditer(r'(?<![.\w])(?:function\s+(\w+)|(receive|fallback))\s*\(', text):
        after, arity = close(text, m.end())
        head = re.compile(r'([^{;]*)\{').match(text, after)
        if not head:
            continue
        end, _ = close(text, head.end())
        modifiers = head.group(1)
        entry = bool(re.search(r'\b(external|public)\b', modifiers)) and not re.search(r'\b(view|pure)\b', modifiers)
        out.append((m.group(1) or m.group(2), arity, entry, text[head.end():end]))
    return out

def scan(root):
    """The state-changing entry points under root/src, and those without an event."""
    files = sources(root)
    defs = [(f, *d) for f in files for d in functions(f)]
    groups = {}
    for i, (f, name, arity, _, _) in enumerate(defs):
        groups.setdefault((name, arity), {}).setdefault(f, []).append(i)
    emitting = set()
    imported = {f: set(re.findall(r'import[^;]*?([\w.]+\.sol)"', open(f).read())) for f in files}

    def emits(f, body):
        points = [m.start() for m in re.finditer(r'\bemit\s', body)]
        for m in re.finditer(r'(\.\s*)?\b(\w+)\s*\(', body):
            for g, group in groups.get((m.group(2), close(body, m.end())[1]), {}).items():
                # A dotted call leaves the file, to an entry point; a bare one stays in
                # it, or reaches an internal function of a file it imports.
                if m.group(1):
                    group = [i for i in group if defs[i][3]] if g != f else []
                elif g != f:
                    group = [i for i in group if not defs[i][3]] if os.path.basename(g) in imported[f] else []
                if group and emitting.issuperset(group):
                    points.append(m.start())
        first = min(points, default=None)
        return first is not None and not any(r.end() <= first for r in re.finditer(r'\breturn\b[^;]*;', body))

    grew = True
    while grew:
        grew = False
        for i, (f, _, _, _, body) in enumerate(defs):
            if i not in emitting and emits(f, body):
                emitting.add(i)
                grew = True
    entries = [i for i, d in enumerate(defs) if d[3]]
    missing = [(defs[i][0][len(root) + 1:], defs[i][1], defs[i][2]) for i in entries if i not in emitting]
    return len(entries), len(files), missing

def self_test():
    sources = {
        'A.sol': '''contract A {
            receive() external payable { held += msg.value; }
            fallback() external { held = 1; }
            function set(uint256 a) external { held = a; emit Set(a); }
            function set(uint256 a, uint256 b) external { held = a + b; }
            function late(uint256 a) external { if (a == 0) { held = 1; return; } emit Set(a); }
            function viaHelper(uint256 a) external { _late(a); }
            function _late(uint256 a) internal { if (a == 0) return; emit Set(a); }
            function _always(uint256 a) internal { emit Set(a); }
            function forwards() external { set(1); }
            function reads() external view returns (uint256) { return held; }
        }''',
        'C.sol': '''import "./A.sol";
        contract C is A {
            function inherits(uint256 a) external { held = a; _always(a); }
        }''',
        'B.sol': '''contract B {
            /* see http://example.invalid */
            function behindALink() external { held = 1; }
            /* two slashes inside a block comment open no line comment */
            function unimported(uint256 a) external { _always(a); }
            function relay(A a) external returns (uint256) { return a.set(2); }
            function drops(A a) external { a.set(2, 3); }
        }''',
    }
    with tempfile.TemporaryDirectory() as root:
        os.mkdir(root + '/src')
        for name, text in sources.items():
            with open(root + '/src/' + name, 'w') as out:
                out.write(text)
        found = sorted((name, arity) for _, name, arity in scan(root)[2])
    expected = [('behindALink', 0), ('drops', 1), ('fallback', 0), ('late', 1), ('receive', 0), ('set', 2), ('unimported', 1), ('viaHelper', 1)]
    if found != expected:
        print(f"self-test failed: listed {found}, expected {expected}")
        return 1
    print("self-test passed")
    return 0

if __name__ == '__main__':
    if sys.argv[1:] == ['--self-test']:
        sys.exit(self_test())
    entries, files, missing = scan(sys.argv[1] if len(sys.argv) > 1 else '.')
    for path, name, arity in missing:
        print(f"{path}: {name} ({arity} parameters) changes state and no event stands on its path")
    print(f"{entries} state-changing functions read in {files} files; {len(missing)} without an event")
    sys.exit(1 if missing else 0)
