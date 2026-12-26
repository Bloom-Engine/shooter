# PNG maps inside a GLB -> JPEG (blender writes PNG), geometry untouched
import json,struct,io,sys
from PIL import Image
b=open(sys.argv[1],'rb').read(); n=struct.unpack('<I',b[12:16])[0]; j=json.loads(b[20:20+n]); B=b[28+n:]
V=[B[v.get('byteOffset',0):v.get('byteOffset',0)+v['byteLength']] for v in j['bufferViews']]
for i in j['images']:
    im=Image.open(io.BytesIO(V[i['bufferView']]))
    if i['mimeType']=='image/png' and im.size[0]>64: f=io.BytesIO(); im.convert('RGB').save(f,'JPEG',quality=94,subsampling=0); V[i['bufferView']]=f.getvalue(); i['mimeType']='image/jpeg'
buf=bytearray()
for v,d in zip(j['bufferViews'],V): buf+=b'\0'*(-len(buf)%4); v['byteOffset']=len(buf); v['byteLength']=len(d); buf+=d
buf+=b'\0'*(-len(buf)%4); j['buffers'][0]['byteLength']=len(buf); js=json.dumps(j,separators=(',',':')).encode(); js+=b' '*(-len(js)%4)
open(sys.argv[2],'wb').write(struct.pack('<4sII',b'glTF',2,28+len(js)+len(buf))+struct.pack('<I4s',len(js),b'JSON')+js+struct.pack('<I4s',len(buf),b'BIN\0')+buf)
