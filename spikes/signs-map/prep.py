import json,glob,re,math,collections as C
SP='/tmp/claude-1000/s/258778710885/scratchpad'
raw=[]
for f in sorted(glob.glob(SP+'/nh/page*.json')):
    raw+=json.load(open(f))['D2Payload']['vmsControllerStatus']
pub=json.load(open(SP+'/nh/page0.json'))['D2Payload']['publicationTime']
def jnum(j):
    m=re.match(r'(\d+)([A-Z]?)',j or '');
    return (int(m.group(1))+ (0.5 if m.group(2) else 0)) if m else None
signs=[]
for s in raw:
    v=s['vmsStatus'][0]['vmsStatus']; ext=v['vmsStatusExtensionG']
    loc=ext['vmsLocation']['locPointLocation']; pc=loc['pointByCoordinates']['pointCoordinates']
    sp=loc['supplementaryPositionalDescription']; desc=sp['locationDescription']
    road=(sp.get('roadInformation') or [{}])[0].get('roadName','?')
    dirn=sp.get('supplementaryPositionalDescriptionExtensionG',{}).get('direction','')
    size=ext.get('description') or ''
    m=re.match(r'(\d+)x(\d+)',size); rows,cols=(int(m.group(1)),int(m.group(2))) if m else (2,16)
    lines=[];t='';kind=''
    for mm in v.get('vmsMessage',[]):
        msg=mm['vmsMessage']; t=msg.get('timeLastSet',''); kind=(msg.get('messageInformationType') or [''])[0]
        for da in msg.get('displayAreaSettings',[]):
            for l in da['displayAreaSettings'].get('vmsTextDisplay',{}).get('textLine',[]):
                tl=l.get('textLine',{}); tx=tl.get('textLine','') if isinstance(tl,dict) else ''
                lines.append(tx.rstrip())
    while lines and not lines[-1].strip(): lines.pop()
    lit=any(x.strip() for x in lines)
    # junction context
    ja=jb=None
    for p in [r'between J(\w+) and J(\w+)', r'within J(\w+)', r'\bJ(\w+) \S+ (?:exit|access)']:
        mm2=re.search(p,desc)
        if mm2:
            g=mm2.groups(); ja=g[0]; jb=g[1] if len(g)>1 else g[0]; break
    signs.append(dict(id=ext.get('externalIdentifier'),lat=round(pc['latitude'],5),lon=round(pc['longitude'],5),road=road,dir=dirn,desc=desc,rows=rows,cols=cols,lines=lines if lit else [],t=t,kind=kind,ja=ja,jb=jb))
print('signs',len(signs),'lit',sum(1 for s in signs if s['lines']))
# road skeleton: MST per road with max edge 12 km
def dist(a,b):
    dx=(a['lon']-b['lon'])*math.cos(math.radians(52.5))*111; dy=(a['lat']-b['lat'])*111
    return math.hypot(dx,dy)
byroad=C.defaultdict(list)
for i,s in enumerate(signs): byroad[s['road']].append(i)
edges=[]
for r,idx in byroad.items():
    if len(idx)<2: continue
    intree={idx[0]}; best={j:(dist(signs[idx[0]],signs[j]),idx[0]) for j in idx[1:]}
    while best:
        j=min(best,key=lambda k:best[k][0]); d,p=best.pop(j); intree.add(j)
        if d<12: edges.append([p,j])
        for k in best:
            dk=dist(signs[j],signs[k])
            if dk<best[k][0]: best[k]=(dk,j)
print('edges',len(edges))
# junction positions per road
jpts=C.defaultdict(list)
for s in signs:
    if s['ja'] and s['ja']==s['jb']: jpts[(s['road'],s['ja'])].append((s['lat'],s['lon'],2))
    elif s['ja'] and s['jb']:
        for j in (s['ja'],s['jb']): jpts[(s['road'],j)].append((s['lat'],s['lon'],1))
junc={}
for (r,j),pts in jpts.items():
    strong=[p for p in pts if p[2]==2]
    use=strong or pts
    if not strong:
        # midpoint of closest pair between the two neighbouring stretches is too fiddly: mean of all mentions
        pass
    junc.setdefault(r,{})[j]=[round(sum(p[0] for p in use)/len(use),5),round(sum(p[1] for p in use)/len(use),5)]
# refs: messages naming ROAD Ja-Jb
pat=re.compile(r'\b(M\d+|A\d+\(M\)|A\d+)\b\s*(?:CLOSED\s*)?J(\d+[A-Z]?)\s*-\s*J?(\d+[A-Z]?)',re.I)
refs={}
for i,s in enumerate(signs):
    if not s['lines']: continue
    t=' '.join(x.strip() for x in s['lines'])
    for m in pat.finditer(t):
        road=m.group(1).upper().replace('(M)','M') if False else m.group(1).upper()
        rkey=road.replace('(M)','M')  # NH roadName uses A1M
        a,b=m.group(2).upper(),m.group(3).upper()
        key=f'{rkey} J{a}-J{b}'
        r=refs.setdefault(key,dict(road=rkey,a=a,b=b,signs=[],texts=C.Counter()))
        if i not in r['signs']: r['signs'].append(i); r['texts'][' / '.join(x.strip() for x in s['lines'] if x.strip())]+=1
out_refs=[]
for k,r in refs.items():
    J=junc.get(r['road'],{})
    lo,hi=sorted([jnum(r['a']),jnum(r['b'])])
    path=sorted([(jnum(j),pt) for j,pt in J.items() if jnum(j) is not None and lo<=jnum(j)<=hi])
    if jnum(r['a'])>jnum(r['b']): path=path[::-1]
    out_refs.append(dict(key=k,road=r['road'],signs=r['signs'],path=[p for _,p in path],top=r['texts'].most_common(1)[0][0]))
out_refs.sort(key=lambda r:-len(r['signs']))
print('refs',len(out_refs),[(r['key'],len(r['signs']),len(r['path'])) for r in out_refs[:12]])
# outline
geo=json.load(open(SP+'/geo/mu50.geojson'))
outline={}
for f in geo['features']:
    n=f['properties'].get('NAME')
    if n in ('England','Wales','Scotland','N. Ireland','Ireland'):
        g=f['geometry']; polys=g['coordinates'] if g['type']=='MultiPolygon' else [g['coordinates']]
        outline[n]=[[[round(x,3),round(y,3)] for x,y in ring] for poly in polys for ring in poly[:1]]
for s in signs: s.pop('ja');s.pop('jb')
json.dump(dict(pub=pub,signs=signs,edges=edges,refs=out_refs,outline=outline,junc=junc),open(SP+'/proto/data.json','w'),separators=(',',':'))
import os;print('bytes',os.path.getsize(SP+'/proto/data.json'))
