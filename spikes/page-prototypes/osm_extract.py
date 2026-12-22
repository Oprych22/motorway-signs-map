import osmium,json,sys
class H(osmium.SimpleHandler):
    def __init__(s): super().__init__(); s.ways=[]; s.j=[]
    def node(s,n):
        if n.tags.get('highway')=='motorway_junction' and 'ref' in n.tags: s.j.append([n.tags.get('ref'),round(n.location.lat,5),round(n.location.lon,5)])
    def way(s,w):
        h=w.tags.get('highway')
        if h in ('motorway','trunk','primary'):
            try: pts=[[round(n.lon,4),round(n.lat,4)] for n in w.nodes]
            except osmium.InvalidLocationError: return
            s.ways.append([h[0],w.tags.get('ref',''),pts])
h=H(); h.apply_file(sys.argv[1],locations=True,idx='flex_mem')
json.dump({'ways':h.ways,'junc':h.j},open(sys.argv[2],'w'),separators=(',',':'))
print(len(h.ways),len(h.j))
