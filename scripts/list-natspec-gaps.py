#!/usr/bin/env python3
"""list-natspec-gaps.py: list every external or public function and every event
under src/ (mocks and fuzzing harnesses excluded) that lacks NatSpec, a @param
for one of its parameters, or a @return for one of its return values. Public
state variables without NatSpec are listed too, and do not fail the run: the
row "Annotate Code with NatSpec" of docs/RELEASE_CHECKLISTS.md counts
functions and events only.

    python3 scripts/list-natspec-gaps.py [root]     exit 1 on a function or event gap

It reads only a comment block placed directly above a declaration.
"""
import re,sys,os,glob
root=sys.argv[1] if len(sys.argv)>1 else '.'
failed=0
files=[f for f in glob.glob(root+'/src/**/*.sol',recursive=True) if '/mocks/' not in f and '/echidna/' not in f]
def doc_before(lines,i):
    j=i-1; block=[]
    while j>=0:
        s=lines[j].strip()
        if s.startswith('///') or s.startswith('*') or s.startswith('/**') or s.endswith('*/'):
            block.insert(0,s); j-=1
        elif s=='' : break
        else: break
    return '\n'.join(block)
for f in sorted(files):
    L=open(f).read().split('\n')
    i=0
    while i<len(L):
        s=L[i].strip()
        m=re.match(r'(function|event)\s+(\w+)\s*\(',s)
        if m:
            # gather signature
            sig=s; k=i
            while not re.search(r'[;{]\s*$',sig) and k+1<len(L):
                k+=1; sig+=' '+L[k].strip()
            kind,name=m.group(1),m.group(2)
            if kind=='function' and not re.search(r'\b(external|public)\b',sig): i=k+1; continue
            d=doc_before(L,i)
            probs=[]
            if not d: probs.append('no NatSpec')
            else:
                if '@notice' not in d and '@dev' not in d and '@inheritdoc' not in d: probs.append('no @notice/@dev')
                if '@inheritdoc' not in d:
                    pm=re.match(r'.*?\((.*?)\)',sig)
                    params=pm.group(1) if pm else ''
                    for p in [x.strip() for x in params.split(',') if x.strip()]:
                        toks=p.split(); pn=toks[-1] if len(toks)>=2 and toks[-1] not in ('calldata','memory','storage','indexed') else None
                        if pn and not re.search(r'@param\s+'+re.escape(pn)+r'\b',d): probs.append('@param '+pn)
                    rm=re.search(r'returns\s*\((.*?)\)',sig)
                    if rm:
                        nret=len([x for x in rm.group(1).split(',') if x.strip()])
                        if d.count('@return')<nret: probs.append('@return (%d of %d)'%(d.count('@return'),nret))
            if probs:
                failed+=1
                print('%s:%d %s %s: %s'%(os.path.relpath(f,root),i+1,kind,name,', '.join(probs)))
            i=k+1; continue
        m=re.match(r'([\w\[\]\(\) =>.]+?)\s+public\s+(constant\s+|immutable\s+)?(\w+)\s*[;=]',s)
        if m and not s.startswith('function') and not s.startswith('//'):
            d=doc_before(L,i)
            if not d: print('%s:%d public variable %s: no NatSpec'%(os.path.relpath(f,root),i+1,m.group(3)))
        i+=1
print('%d function or event gap(s)'%failed)
sys.exit(1 if failed else 0)
