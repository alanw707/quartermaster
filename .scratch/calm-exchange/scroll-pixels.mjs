import {chromium} from './scroll/node_modules/playwright-core/index.mjs';
import {readFileSync} from 'node:fs';
const styles=readFileSync('scroll/ui/style.css','utf8').match(/\.exchange-pane\.more-below::after \{[^}]+\}/)[0];
const browser=await chromium.launch({channel:'msedge'});
try{for(const [theme,bg,ink] of [['light','#fff','#000'],['dark','#15171a','#fff']]){
 const p=await browser.newPage({colorScheme:theme});
 await p.setContent(`<style>body{margin:0}div{width:100px;height:24px;position:relative;--s-5:24px;--bg:${bg};background:${ink}}${styles}</style><div class="exchange-pane more-below"></div>`);
 const data=(await p.locator('div').screenshot()).toString('base64');
 const values=await p.evaluate(async b=>{const i=new Image();i.src='data:image/png;base64,'+b;await i.decode();const c=document.createElement('canvas').getContext('2d');c.drawImage(i,0,0);return [0,6,12,18,23].map(y=>c.getImageData(40,y,1,1).data[0])},data);
 console.log(theme,values); if(!values.every((v,i)=>!i||(v-values[i-1])*(theme==='light'?1:-1)>0))throw Error('no fade'); await p.close();
}}finally{await browser.close()}
