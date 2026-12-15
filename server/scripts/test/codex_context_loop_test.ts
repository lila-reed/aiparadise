import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createCodexRuntime } from '../../lilanode/server/scripts/agent_tools/codex/runtime.js';
import type { AgentContext } from '../../lilanode/server/scripts/agent_tools/common/runtime.js';

/** 真 SDK、临时 CODEX_HOME 和本地假响应。只验证当前线程，绝不读取订阅凭据。 */
for(const manual of [true,false])test('Codex SDK 原生压缩后继续原工具循环 · '+(manual?'手动':'自动'),async t=>{
  const control:AgentContext={phase:'running',threshold:manual?10000:1000};
  const phases:string[]=[];
  let resumed=false;
  const server=createServer(async(req,res)=>{
    const chunks:Buffer[]=[];
    for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks).toString());
    const step=phases.push(control.phase);
    if(step===3)resumed=JSON.stringify(body.input).includes('summary-placeholder');
    const text=step===1?JSON.stringify({next:'read',params:{},reply:''}):
      step===2?'summary-placeholder':JSON.stringify({next:'final',params:{},reply:'done'});
    const item={type:'message',id:'msg_'+step,role:'assistant',status:'completed',content:[{type:'output_text',text}]};
    const usage={input_tokens:1500,output_tokens:5,total_tokens:1505};
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const event of [
      {type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response:{id:'resp_'+step,status:'completed',output:[item],usage}},
    ])res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
    res.end();
  });
  await once(server.listen(0,'127.0.0.1'),'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const address=server.address();
  assert.ok(address&&typeof address!=='string');
  const runtime=createCodexRuntime({model:'offline-test',apiKey:'fake',baseUrl:'http://127.0.0.1:'+address.port+'/v1',turnTimeoutMs:20000});
  runtime.bindContext!(control);
  const schema={type:'object',properties:{},additionalProperties:false};
  const session=await runtime.createSession({
    id:'offline',name:'offline',instructions:'test',maxSteps:2,
    tools:{read:{handler:'read',inputSchema:schema,outputSchema:schema,description:'read'}},
  },{handlers:{read:async()=>{
    if(manual)control.phase='queued';
    return {};
  }}});
  const usage:unknown[]=[];
  const result=await session.generate('test',{onEvent(type,data){
    if(type==='step-finish')usage.push(data);
  }});
  assert.equal(usage.length,2);
  assert.equal(result.text,'done');
  assert.deepEqual(phases,['running','compacting','running']);
  assert.equal(resumed,true);
  assert.equal(control.result,'completed');
  assert.equal(control.phase,'closed');
  assert.equal(control.tokens,1505);
});
