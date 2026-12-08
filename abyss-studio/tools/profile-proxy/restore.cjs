const fs=require('node:fs');
const {ensureProfileProxyService}=require('../../desktop/services.cjs');

function readBytes(size){
 const buffer=Buffer.alloc(size);
 let offset=0;
 while(offset<size){
  const count=fs.readSync(0,buffer,offset,size-offset,null);
  if(!count)throw Error('Incomplete request');
  offset+=count;
 }
 return buffer;
}
async function restore(){
 const size=readBytes(4).readUInt32LE();
 if(!size || size>128)return false;
 if(JSON.parse(readBytes(size).toString()).action!=='restore')return false;
 return ensureProfileProxyService();
}
restore().catch(()=>false).then(ready=>{
 const body=Buffer.from(JSON.stringify({ready})),header=Buffer.alloc(4);
 header.writeUInt32LE(body.length);
 process.stdout.write(Buffer.concat([header,body]));
});
