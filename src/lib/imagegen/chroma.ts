import "server-only";
import sharp from "sharp";
import { imagegenChromaSchema } from "./schema";
import { decodeImagegenPixels, type DecodedImagegenPixels } from "./pixels";
import type { ImagegenRequest } from "./types";
type RGB=[number,number,number];
const clamp=(v:number)=>Math.max(0,Math.min(255,Math.round(v)));
const median=(values:number[])=>{values.sort((a,b)=>a-b);const i=Math.floor(values.length/2);return values.length%2?values[i]:(values[i-1]+values[i])/2;};
// Numeric MinFilter, unlike Sharp's black-foreground binary morphological operations.
function contractMatte(input:Buffer,width:number,height:number,radius:number):Buffer{
  const horizontal=Buffer.alloc(input.length),result=Buffer.alloc(input.length),queue=new Int32Array(Math.max(width,height));
  const pass=(source:Buffer,destination:Buffer,lines:number,length:number,stride:number,offsetStride:number)=>{
    for(let line=0;line<lines;line++){
      const offset=line*offsetStride;let head=0,tail=0,right=-1;
      for(let position=0;position<length;position++){
        const limit=Math.min(length-1,position+radius);
        while(right<limit){right++;while(tail>head&&source[offset+queue[tail-1]*stride]>=source[offset+right*stride])tail--;queue[tail++]=right;}
        const left=Math.max(0,position-radius);while(queue[head]<left)head++;
        destination[offset+position*stride]=source[offset+queue[head]*stride];
      }
    }
  };
  pass(input,horizontal,height,width,1,width);pass(horizontal,result,width,height,width,1);return result;
}
function sampleKey(data:Buffer,width:number,height:number,mode:"corners"|"border"):RGB{
  const samples:number[][]=[[],[],[]],add=(x:number,y:number)=>{const i=(y*width+x)*4;for(let c=0;c<3;c++)samples[c].push(data[i+c]);};
  if(mode==="corners"){
    const patch=Math.max(1,Math.min(width,height,12));
    for(const [left,top] of [[0,0],[width-patch,0],[0,height-patch],[width-patch,height-patch]])for(let y=top;y<top+patch;y++)for(let x=left;x<left+patch;x++)add(x,y);
  }else{
    const band=Math.max(1,Math.min(width,height,6)),step=Math.max(1,Math.floor(Math.min(width,height)/256));
    for(let x=0;x<width;x+=step)for(let y=0;y<band;y++){add(x,y);add(x,height-1-y);}
    for(let y=0;y<height;y+=step)for(let x=0;x<band;x++){add(x,y);add(width-1-x,y);}
  }
  return samples.map(v=>clamp(median(v))) as RGB;
}
/** Apache-2.0 adaptation of remove_chroma_key.py; see vendor/imagegen/NOTICE.md. */
export async function removeChroma(bytes:Buffer,raw:NonNullable<ImagegenRequest["chroma"]>):Promise<Buffer>{
  const options=imagegenChromaSchema.parse(raw),decoded=await decodeImagegenPixels(bytes,"output");
  await applyChromaToPixels(decoded,options);
  return sharp(decoded.data,{raw:{width:decoded.info.width,height:decoded.info.height,channels:4}}).png().toBuffer();
}

/** Mutates exclusively owned, decoded sRGB RGBA; options must be schema-validated.
 * The byte API above remains available for callers that need a standalone PNG. */
export async function applyChromaToPixels({data,info}:DecodedImagegenPixels,options:NonNullable<ImagegenRequest["chroma"]>):Promise<void>{
  // Only edge processing needs the pre-key alpha ceiling. Capture it in the
  // existing matte pass instead of allocating and scanning every image twice.
  const pixelCount=info.width*info.height;
  const originalAlpha=options.edgeContract||options.edgeFeather?Buffer.allocUnsafe(pixelCount):undefined;
  const key:RGB=options.autoKey==="none"?[parseInt(options.keyColor.slice(1,3),16),parseInt(options.keyColor.slice(3,5),16),parseInt(options.keyColor.slice(5,7),16)]:sampleKey(data,info.width,info.height,options.autoKey);
  const k0=key[0],k1=key[1],k2=key[2];
  const max=k0>=k1?(k0>=k2?k0:k2):(k1>=k2?k1:k2);
  const spill=max<128?[]:[0,1,2].filter(c=>key[c]>=max-16&&key[c]>=128);
  const other=[0,1,2].filter(c=>!spill.includes(c));
  const spillLen=spill.length,otherLen=other.length;
  const s0=spill[0]??0,s1=spill[1]??0,s2=spill[2]??0;
  const o0=other[0]??0,o1=other[1]??0,o2=other[2]??0;
  const tolerance=options.tolerance,softMatte=options.softMatte;
  const transparentThreshold=options.transparentThreshold,thresholdSpan=options.opaqueThreshold-transparentThreshold;
  const spillCleanup=options.spillCleanup;
  const len=data.length;
  for(let i=0,p=0;i<len;i+=4,p++){
    const aIn=data[i+3];
    if(originalAlpha)originalAlpha[p]=aIn;
    const r=data[i],g=data[i+1],b=data[i+2];
    const d0=r>=k0?r-k0:k0-r,d1=g>=k1?g-k1:k1-g,d2=b>=k2?b-k2:k2-b;
    const distance=d0>=d1?(d0>=d2?d0:d2):(d1>=d2?d1:d2);
    let strength=0;
    if(spillLen===1)strength=data[i+s0];
    else if(spillLen===2){const v0=data[i+s0],v1=data[i+s1];strength=v0<v1?v0:v1;}
    else if(spillLen===3){strength=r<g?(r<b?r:b):(g<b?g:b);}
    let nonKey=0;
    if(otherLen===1)nonKey=data[i+o0];
    else if(otherLen===2){const v0=data[i+o0],v1=data[i+o1];nonKey=v0>v1?v0:v1;}
    else if(otherLen===3){nonKey=r>g?(r>b?r:b):(g>b?g:b);}
    const dominance=strength-nonKey;
    const keyLike=distance<=32||!spillLen||dominance>=16;
    let matte=distance<=tolerance?0:255;
    if(softMatte&&keyLike){
      let ratio=(distance-transparentThreshold)/thresholdSpan;
      if(ratio<0)ratio=0;else if(ratio>1)ratio=1;
      const smooth=clamp(255*ratio*ratio*(3-2*ratio));
      let dominanceAlpha=255;
      if(spillLen&&dominance>0){
        const denom=max-nonKey>1?max-nonKey:1;
        const frac=dominance/denom;
        dominanceAlpha=clamp(255*(1-(frac<1?frac:1)));
      }
      matte=smooth<dominanceAlpha?smooth:dominanceAlpha;
    }
    let alpha=clamp(matte*aIn/255);if(alpha>0&&alpha<=8)alpha=0;
    if(!alpha){data[i]=0;data[i+1]=0;data[i+2]=0;data[i+3]=0;continue;}
    if(spillCleanup&&keyLike&&alpha<252){
      const ceiling=nonKey>1?nonKey-1:0;
      if(spillLen>=1&&data[i+s0]>ceiling)data[i+s0]=ceiling;
      if(spillLen>=2&&data[i+s1]>ceiling)data[i+s1]=ceiling;
      if(spillLen===3&&data[i+s2]>ceiling)data[i+s2]=ceiling;
    }
    data[i+3]=alpha;
  }
  if(originalAlpha){
    let alpha:Buffer=Buffer.allocUnsafe(pixelCount);for(let i=0;i<pixelCount;i++)alpha[i]=data[i*4+3];
    if(options.edgeContract)alpha=contractMatte(alpha,info.width,info.height,options.edgeContract);
    let layer=sharp(alpha,{raw:{width:info.width,height:info.height,channels:1}});
    if(options.edgeFeather)layer=layer.blur(Math.max(0.3,options.edgeFeather));
    const modified=await layer.toColourspace("b-w").raw().toBuffer({resolveWithObject:true});
    const mData=modified.data,mChannels=modified.info.channels;
    for(let i=0,i4=0,mi=0;i<pixelCount;i++,i4+=4,mi+=mChannels){
      const oa=originalAlpha[i],ma=mData[mi];
      const value=oa<ma?oa:ma;
      data[i4+3]=value;
      if(!value){data[i4]=0;data[i4+1]=0;data[i4+2]=0;}
    }
  }
}
