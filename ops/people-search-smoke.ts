import assert from 'node:assert/strict';
import {createIdentity,updateProfile,request,validateCard} from '../src/crypto.ts';
const origin=process.env.SMOKE_ORIGIN||'https://quanto-messenger.vercel.app';
const viewer=createIdentity('Search release QA viewer');
const person=await updateProfile(createIdentity('Search release QA profile'),{name:'Search release QA profile',handle:'search_qa_'+Date.now()});
async function post(i:typeof viewer,action:string,data:unknown){const r=await fetch(origin+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(request(i,action,data))});const body=await r.json();assert.equal(r.status,200,body.error);return body;}
for(const identity of [viewer,person])await post(identity,'register',{card:identity.card});
const result=await post(viewer,'people-search',{query:'@'+person.card.handle});
assert.equal(result.people.length,1);assert.equal(result.people[0].id,person.card.id);assert.equal(result.people[0].wallet,undefined);assert.equal(result.people[0].proof,undefined);
const full=(await post(viewer,'contact',{id:'@'+person.card.handle})).card;await validateCard(full);assert.equal(full.id,person.card.id);assert.equal(full.handle,person.card.handle);
assert.deepEqual((await post(person,'people-search',{query:'@'+person.card.handle})).people,[]);
console.log('PASS: public hosted search returns an unsigned summary (no wallet), exact @username lookup returns the signed card, and excludes the caller.');
