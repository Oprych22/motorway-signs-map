import json, math, sys
SP = '/tmp/claude-1000/s/258778710885/scratchpad/'
osm = json.load(open(sys.argv[1]))
D = json.load(open(SP + 'proto2/data.json'))
S = D['signs']
KX = math.cos(math.radians(52.5)) * 111.0
KY = 111.0

def dp(pts, tol):
    if len(pts) < 3: return pts
    a, b = pts[0], pts[-1]
    dx, dy = (b[0]-a[0])*KX, (b[1]-a[1])*KY
    L = math.hypot(dx, dy) or 1e-9
    best, bi = -1, 0
    for i in range(1, len(pts)-1):
        px, py = (pts[i][0]-a[0])*KX, (pts[i][1]-a[1])*KY
        d = abs(px*dy - py*dx)/L
        if d > best: best, bi = d, i
    if best <= tol: return [a, b]
    return dp(pts[:bi+1], tol)[:-1] + dp(pts[bi:], tol)

norm = lambda r: r.replace('(', '').replace(')', '').replace(' ', '').upper()
# grid of signs by road
grid = {}
for i, s in enumerate(S):
    grid.setdefault((norm(s['road']), int(s['lon']*KX/2), int(s['lat']*KY/2)), []).append(i)

def merge(raw):
    groups = {}
    for t, ref, pts in raw: groups.setdefault((t, ref), []).append([tuple(x) for x in pts])
    out = []
    for (t, ref), lines in groups.items():
        starts = {}
        for i, l in enumerate(lines): starts.setdefault(l[0], []).append(i)
        used = [False]*len(lines)
        ends = {}
        for i, l in enumerate(lines): ends.setdefault(l[-1], []).append(i)
        for i in range(len(lines)):
            if used[i]: continue
            # walk back to a chain start
            cur = i; seen = {i}
            while True:
                prev = [j for j in ends.get(lines[cur][0], []) if not used[j] and j not in seen]
                if not prev: break
                cur = prev[0]; seen.add(cur)
            chain = list(lines[cur]); used[cur] = True
            while True:
                nxt = [j for j in starts.get(chain[-1], []) if not used[j]]
                if not nxt: break
                used[nxt[0]] = True; chain += lines[nxt[0]][1:]
            out.append([t, ref, [list(x) for x in chain]])
    return out
osm['ways'] = merge(osm['ways'])
ways = []
for t, ref, pts in osm['ways']:
    tol = 0.03 if t == 'm' else 0.05 if t == 't' else 0.12
    p = dp(pts, tol)
    refs = [norm(r) for r in ref.split(';') if r.strip()]
    near = []
    if t in 'mt' and refs:
        for k in range(len(p)-1):
            ax, ay, bx, by = p[k][0]*KX, p[k][1]*KY, p[k+1][0]*KX, p[k+1][1]*KY
            hit = []
            cells = {(int(x/2), int(y/2)) for x, y in ((ax, ay), (bx, by), ((ax+bx)/2, (ay+by)/2))}
            for r in refs:
                cand = set()
                for gx, gy in cells:
                    for ox in (-1, 0, 1):
                        for oy in (-1, 0, 1): cand.update(grid.get((r, gx+ox, gy+oy), []))
                for i in cand:
                    sx, sy = S[i]['lon']*KX, S[i]['lat']*KY
                    dx, dy = bx-ax, by-ay; L2 = dx*dx+dy*dy or 1e-9
                    u = max(0, min(1, ((sx-ax)*dx+(sy-ay)*dy)/L2))
                    if math.hypot(sx-(ax+u*dx), sy-(ay+u*dy)) < 1.2: hit.append(i)
            if hit: near.append([k, sorted(set(hit))])
    if t == 'p' and len(p) == 2 and math.hypot((p[0][0]-p[1][0])*KX, (p[0][1]-p[1][1])*KY) < 0.3: continue
    ways.append([t, ref, [round(c, 4 if t != 'p' else 3) for xy in p for c in xy], near])
# junctions: one point per (ref) cluster
J = []
for ref, la, lo in osm['junc']:
    if not any(r == ref and abs(a-la) < .01 and abs(b-lo) < .015 for r, a, b in J): J.append([ref, la, lo])
D['roads'] = ways
D['ojunc'] = J
json.dump(D, open(SP + 'proto2/data.json', 'w'), separators=(',', ':'))
import os
print('ways', len(ways), 'pts', sum(len(w[2])//2 for w in ways), 'junc', len(J), 'segments with signs', sum(len(w[3]) for w in ways), 'bytes', os.path.getsize(SP + 'proto2/data.json'))
