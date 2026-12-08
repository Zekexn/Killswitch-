const WebSocket=require('ws');
function cl(name,reg){return new Promise(r=>{const w=new WebSocket('ws://localhost:3055');const c={w,name,msgs:[],id:0};
 w.on('open',()=>w.send(JSON.stringify({t:reg?'register':'login',name,pass:'secret1'})));
 w.on('message',d=>{const m=JSON.parse(d);c.msgs.push(m);if(m.t==='go')c.id=m.ids[name];if(m.t==='me')r(c);});});}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const last=(c,t)=>c.msgs.filter(m=>m.t===t).pop();
(async()=>{
 const a=await cl('alice',1),b=await cl('bob',1);
 a.w.send(JSON.stringify({t:'fadd',to:'bob'}));await sleep(150);
 console.log('bob reqs',last(b,'friends').reqs);
 b.w.send(JSON.stringify({t:'facc',from:'alice'}));await sleep(150);
 console.log('alice friends',JSON.stringify(last(a,'friends').list));
 a.w.send(JSON.stringify({t:'invite',to:'bob'}));await sleep(150);
 console.log('bob inv',JSON.stringify(last(b,'inv')));
 b.w.send(JSON.stringify({t:'join',lobby:'alice'}));await sleep(150);
 console.log('lobby',JSON.stringify(last(a,'lobby')));
 a.w.send(JSON.stringify({t:'start'}));await sleep(200);
 console.log('go ids',JSON.stringify(last(a,'go')),a.id,b.id);
 a.w.send(JSON.stringify({t:'g',m:{t:'s',i:99,n:'x',a:[1.5,2.5,0.3,0,0]}}));
 a.w.send(JSON.stringify({t:'g',m:{t:'h',to:b.id,d:9999,by:77}}));
 a.w.send(JSON.stringify({t:'g',m:{t:'evil',x:1}}));
 await sleep(200);
 console.log('bob got',JSON.stringify(b.msgs.filter(m=>m.t==='g').map(m=>m.m)));
 b.w.send(JSON.stringify({t:'g',m:{t:'k',by:a.id,id:55}}));await sleep(150);
 console.log('alice got kill',JSON.stringify(a.msgs.filter(m=>m.t==='g').map(m=>m.m)));
 // quick match with two new players
 const c=await cl('carl',1),d=await cl('dana',1);
 c.w.send(JSON.stringify({t:'mode',mode:'1v1'}));d.w.send(JSON.stringify({t:'mode',mode:'1v1'}));
 c.w.send(JSON.stringify({t:'queue'}));d.w.send(JSON.stringify({t:'queue'}));
 await sleep(2500);
 console.log('qm go',JSON.stringify(last(c,'go')),JSON.stringify(last(d,'go')));
 // bad login
 const e=await cl('erin',1);e.w.send(JSON.stringify({t:'login',name:'x',pass:'y'}));
 process.exit(0);
})();
