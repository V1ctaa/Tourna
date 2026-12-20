import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTournament, ApiError } from '../src/validation.ts';
const valid={organisationId:'22222222-2222-4222-8222-222222222222',name:'Kabale Open',gameSlug:'chess',competitionType:'individual',format:'swiss',visibility:'public',minParticipants:2,maxParticipants:64,deliveryMode:'in_person',countryCode:'ug',startsOn:'2027-01-10',endsOn:'2027-01-12'};
test('tournament DTO accepts a valid competition and normalises country code',()=>{const d=parseTournament(valid);assert.equal(d.name,'Kabale Open');assert.equal(d.countryCode,'UG');assert.equal(d.format,'swiss');});
test('tournament DTO rejects unknown fields (no mass assignment)',()=>{assert.throws(()=>parseTournament({...valid,createdBy:'attacker'}),(e:unknown)=>e instanceof ApiError&&e.status===400&&!!e.fields?.createdBy);});
test('tournament DTO rejects invalid date order and capacity',()=>{assert.throws(()=>parseTournament({...valid,startsOn:'2027-02-01',endsOn:'2027-01-01'}),ApiError);assert.throws(()=>parseTournament({...valid,minParticipants:20,maxParticipants:10}),ApiError);assert.throws(()=>parseTournament({...valid,startsOn:'2027-02-30'}),ApiError);});
test('tournament DTO rejects unsupported format and malformed organisation id',()=>{assert.throws(()=>parseTournament({...valid,format:'made_up'}),ApiError);assert.throws(()=>parseTournament({...valid,visibility:'invite_only'}),ApiError);assert.throws(()=>parseTournament({...valid,organisationId:'not-a-uuid'}),ApiError);});
