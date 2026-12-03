// Monta public/models/dualsense.glb (o controle 3D do painel "Teclas do controle", controle-3d.js) a
// partir do "Playstation 5 Dualsense" de AHarmlessPotato (Sketchfab, CC BY 4.0,
// sketchfab.com/3d-models/playstation-5-dualsense-878c1f882808477ab81c2fe86d5a3936), um .glb de 48 MB
// com 3 malhas só. Aqui cada peça solta (as partes conectadas da malha) ganha o nome da ação do controle
// (b0…b16, tp, stickL/R, aroL/R, mudo; o resto é 'corpo'), pela posição; as tangentes saem e as
// texturas entram já reduzidas (JPEG, de 4096 para 2048/1024/512).
//
// Uso, numa pasta com raw/dualsense.glb (o original) e out/0.jpg … out/9.jpg (as 10 imagens do original
// na mesma ordem, reduzidas: 0, 3, 4, 6 e 9 em 2048; 1, 2, 5 e 8 em 512; 7 em 1024):
//   node scripts/montar-dualsense.js public/models/dualsense.glb

const fs=require('fs');const path=require('path');const b=fs.readFileSync(path.resolve('raw/dualsense.glb'));const len=b.readUInt32LE(12);const j=JSON.parse(b.slice(20,20+len).toString());const bin=b.slice(20+len+8);
const acc=(i)=>{const a=j.accessors[i],bv=j.bufferViews[a.bufferView];const n={SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[a.type];const off=(bv.byteOffset||0)+(a.byteOffset||0);const C=a.componentType===5126?Float32Array:a.componentType===5125?Uint32Array:Uint16Array;const st=bv.byteStride?bv.byteStride/C.BYTES_PER_ELEMENT:n;const src=new C(bin.buffer,bin.byteOffset+off,(a.count-1)*st+n);const out=new Float32Array(a.count*n);for(let k=0;k<a.count;k++)for(let c=0;c<n;c++)out[k*n+c]=src[k*st+c];return {d:out,n,count:a.count};};
const nomeDe=(mi,c,s)=>{const [x,y,z]=c,[sx,sy,sz]=s;
  if(mi===2)return 'corpo';
  if(Math.abs(Math.abs(x)-0.47)<0.03&&Math.abs(y-0.49)<0.04)return x<0?'b8':'b9';
  if(Math.abs(x+0.62)<0.16&&y>0.1&&y<0.45&&z>0.2){if(y>0.33)return 'b12';if(y<0.23)return 'b13';return x<-0.62?'b14':'b15';}
  if(Math.abs(x-0.62)<0.2&&y>0.05&&y<0.5&&z>0.2){if(y>0.36)return 'b3';if(y<0.2)return 'b0';return x<0.62?'b2':'b1';}
  if(Math.abs(Math.abs(x)-0.32)<0.05&&Math.abs(y)<0.05&&z>0.25)return (sz>0.04?'stick':'aro')+(x<0?'L':'R');
  if(y>0.45&&z<0&&Math.abs(x)>0.4)return x<0?'b6':'b7';
  if(y>0.5&&z>0.05&&z<0.2&&Math.abs(x)>0.4)return x<0?'b4':'b5';
  if(Math.abs(x)<0.08&&Math.abs(y)<0.07&&z>0.2)return 'b16';
  if(mi===1&&Math.abs(y+0.1)<0.02&&z>0.215&&sx<0.15)return 'mudo';
  if(mi===0&&Math.abs(y-0.41)<0.03&&z>0.2&&sx>0.7)return 'tp';
  return 'corpo';};
const partes=new Map(); // nome -> [{mat, tris:[...], P,...}]
const log={};
j.meshes.forEach((m,mi)=>{const p=m.primitives[0];const A={};for(const k of ['POSITION','NORMAL','TEXCOORD_0'])A[k]=acc(p.attributes[k]);const I=acc(p.indices);const P=A.POSITION;
const par=new Int32Array(P.count).map((_,i)=>i);const f=x=>{while(par[x]!==x){par[x]=par[par[x]];x=par[x];}return x;};const u=(a,b)=>{a=f(a);b=f(b);if(a!==b)par[a]=b;};
const key=new Map();for(let v=0;v<P.count;v++){const k=[0,1,2].map(c=>Math.round(P.d[v*3+c]*1e4)).join(',');if(key.has(k))u(v,key.get(k));else key.set(k,v);}
for(let t=0;t<I.count;t+=3){u(I.d[t],I.d[t+1]);u(I.d[t],I.d[t+2]);}
const cs=new Map();for(let t=0;t<I.count;t+=3){const r=f(I.d[t]);let c=cs.get(r);if(!c){c={tris:[],mn:[1e9,1e9,1e9],mx:[-1e9,-1e9,-1e9]};cs.set(r,c);}c.tris.push(t);for(const v of [I.d[t],I.d[t+1],I.d[t+2]])for(let q=0;q<3;q++){c.mn[q]=Math.min(c.mn[q],P.d[v*3+q]);c.mx[q]=Math.max(c.mx[q],P.d[v*3+q]);}}
for(const c of cs.values()){const cen=c.mn.map((v,q)=>(v+c.mx[q])/2),sz=c.mn.map((v,q)=>c.mx[q]-v);const nome=nomeDe(mi,cen,sz);log[nome]=(log[nome]||0)+c.tris.length;
 if(!partes.has(nome))partes.set(nome,new Map());const pm=partes.get(nome);if(!pm.has(mi))pm.set(mi,{A,I,tris:[]});pm.get(mi).tris.push(...c.tris);}
});
console.log(log);
// GLB novo
const bufs=[];let off=0;const bvs=[],accs=[];
const push=(arr,target)=>{const buf=Buffer.from(arr.buffer,arr.byteOffset,arr.byteLength);const pad=(4-buf.length%4)%4;bvs.push({buffer:0,byteOffset:off,byteLength:buf.length,...(target?{target}:{})});bufs.push(buf);if(pad)bufs.push(Buffer.alloc(pad));off+=buf.length+pad;return bvs.length-1;};
const meshes=[],nodes=[];
for(const [nome,pm] of partes){const prims=[];
 for(const [mi,{A,I,tris}] of pm){const mapa=new Map();const idx=[];for(const t of tris)for(let k=0;k<3;k++){const v=I.d[t+k];if(!mapa.has(v))mapa.set(v,mapa.size);idx.push(mapa.get(v));}
  const nv=mapa.size;const attrs={};
  for(const [k,a] of Object.entries(A)){const o=new Float32Array(nv*a.n);for(const [v,w] of mapa)for(let c=0;c<a.n;c++)o[w*a.n+c]=a.d[v*a.n+c];
   const ac={bufferView:push(o,34962),componentType:5126,count:nv,type:{2:'VEC2',3:'VEC3',4:'VEC4'}[a.n]};
   if(k==='POSITION'){ac.min=[0,1,2].map(c=>{let m=1e9;for(let w=0;w<nv;w++)m=Math.min(m,o[w*3+c]);return m;});ac.max=[0,1,2].map(c=>{let m=-1e9;for(let w=0;w<nv;w++)m=Math.max(m,o[w*3+c]);return m;});}
   accs.push(ac);attrs[k]=accs.length-1;}
  const ia=nv>65535?new Uint32Array(idx):new Uint16Array(idx);accs.push({bufferView:push(ia,34963),componentType:nv>65535?5125:5123,count:idx.length,type:'SCALAR'});
  prims.push({attributes:attrs,indices:accs.length-1,material:j.meshes[mi].primitives[0].material});}
 meshes.push({name:nome,primitives:prims});nodes.push({name:nome,mesh:meshes.length-1});}
const images=[];for(let i=0;i<10;i++){images.push({bufferView:push(new Uint8Array(fs.readFileSync('out/'+i+'.jpg'))),mimeType:'image/jpeg'});}
const mats=j.materials.map(m=>{const n=JSON.parse(JSON.stringify(m));delete n.alphaMode;n.doubleSided=false;return n;});
const nj={asset:{version:'2.0',generator:'sala3d montar.js (Playstation 5 Dualsense, AHarmlessPotato, CC BY 4.0)'},scene:0,scenes:[{nodes:[nodes.length]}],nodes:[...nodes,{name:'DualSense',children:nodes.map((_,i)=>i)}],meshes,materials:mats,textures:j.textures,samplers:j.samplers,images,accessors:accs,bufferViews:bvs,buffers:[{byteLength:off}]};
let js=Buffer.from(JSON.stringify(nj));js=Buffer.concat([js,Buffer.alloc((4-js.length%4)%4,0x20)]);const bb=Buffer.concat(bufs);
const h=Buffer.alloc(12);h.writeUInt32LE(0x46546C67,0);h.writeUInt32LE(2,4);h.writeUInt32LE(12+8+js.length+8+bb.length,8);
const c1=Buffer.alloc(8);c1.writeUInt32LE(js.length,0);c1.writeUInt32LE(0x4E4F534A,4);const c2=Buffer.alloc(8);c2.writeUInt32LE(bb.length,0);c2.writeUInt32LE(0x004E4942,4);
fs.writeFileSync(process.argv[2],Buffer.concat([h,c1,js,c2,bb]));console.log('ok',fs.statSync(process.argv[2]).size);
