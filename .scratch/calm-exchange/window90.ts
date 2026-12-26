import { sandbox } from './win0429/test/harness.ts';
import { desktopFixtures } from './win0429/scripts/desktop-fixtures.ts';
import { screenshot } from './win0429/test/chat-image-fixture.ts';
import { join,basename } from 'node:path';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
const box=sandbox(), fixtures=desktopFixtures(box), fake=fixtures.providers[0][2];
let win: Awaited<ReturnType<typeof fixtures.launch>> | undefined;
try {
 assert.equal((await box.run(['login','anthropic'],'sk-ant-local-fixture-not-a-real-key\n')).code,0);
 fake.script({chunks:['Ready.'],usage:{input:10,output:2}});
 const run=await box.run(['run','--provider','anthropic','--model','claude-sonnet-4-5'],'Test session with workers\n',{QM_ANTHROPIC_BASE_URL:fake.url});assert.equal(run.code,0);
 const root=basename(box.recordFiles()[0]!,'.jsonl');
 for(let i=0;i<127;i++){
 const id='worker-'+i;
 const rows=[{type:'session_start',sessionId:id,cwd:box.work,model:'test'},{type:'started_from',kind:'brief',chief:root,job:i+1,toolCallId:'delegate'},{type:'user_message',message:{content:id}},{type:'session_end',reason:'user_exit'}];
 await Bun.write(join(box.home,'sessions',id+'.jsonl'),rows.map((e,seq)=>JSON.stringify({...e,seq,time:'2026-01-01T12:00:00Z'})).join('\n')+'\n');
 }
 win=await fixtures.launch();const {page,api}=win;
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.locator('#app-version').getByText('0.4.30',{exact:false}).or(page.locator('#app-version').filter({hasText:'0.4.30'})).first().waitFor({timeout:8000});
 assert.ok((await api(`/api/sessions/${root}/continue`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).ok);
 const row=page.locator(`#sidebar [data-session="${root}"].idle`);
 await row.locator('a').click({timeout:10000});await page.locator('#live').waitFor();
 const dialog=page.getByRole('dialog',{name:'Delete session?'});
 const check=dialog.getByRole('checkbox',{name:'Also delete 127 worker sessions'});
 const open=async()=>{await row.hover();await row.locator('.delete-session').click();await dialog.waitFor({timeout:4000});assert.equal(await check.isChecked(),false)};
 await open();assert.equal(await dialog.getByText(/Unsent drafts/).isVisible(),false);
 await dialog.screenshot({path:join(import.meta.dir,'delete-confirm-430.png')});
 await dialog.getByRole('button',{name:'Cancel'}).click();await dialog.waitFor({state:'detached'});
 console.log('Empty composer: visible confirmation; 127 workers unchecked; cancel kept session.');
 await page.locator('#composer input[type=file]').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:screenshot});
 await page.getByAltText('Screenshot preview').waitFor({timeout:5000});await open();
 assert.ok(await dialog.getByText(/Unsent drafts/).isVisible());await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
 assert.ok(await page.getByAltText('Screenshot preview').isVisible());console.log('Image-only draft warned; Escape kept screenshot.');
 await open();await dialog.getByRole('button',{name:'Stop and delete'}).click();await dialog.waitFor({state:'detached',timeout:10000});
 assert.ok(existsSync(join(box.home,'trash','sessions',root+'.jsonl')));assert.equal(box.recordFiles().length,127);assert.deepEqual(errors,[]);
 console.log('Confirmed disposable chief moved to Trash; 127 workers remained; no page errors.');
} finally {try{await win?.stop()}finally{await fixtures.stop();box.cleanup()}}
