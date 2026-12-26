import fs from 'node:fs';
export function sub(p,a,b){let s=fs.readFileSync(p,'utf8').replaceAll('\r\n','\n');if(s.split(a).length!==2)throw Error(p+' '+a);fs.writeFileSync(p,s.replace(a,()=>b))}
export const add=(p,s)=>fs.appendFileSync(p,s);
