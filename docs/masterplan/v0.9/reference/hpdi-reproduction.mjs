// Isolated reproduction of formulas from hpdi-maturity.ts and organization-vitality.ts.
// Source snapshots: DX-OS 0209a50a6d33; Workspace f74cd38935c9.
// Adapted to JavaScript (type annotations removed); no database or app runtime.
import assert from 'node:assert/strict';
const MIN_OPERATING_RECORDS=5, MIN_PROBATION_DECISIONS=10, SHARE_CAP=30;
const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : null);
const mean = values => {const known=values.filter(v=>v!==null); return known.length ? Math.round(known.reduce((a,b)=>a+b,0)/known.length):null};
const oneDecimal=n=>Math.round(n*10)/10;
function shares(raw){const axis=(part,whole)=>whole>0?oneDecimal(SHARE_CAP*part/whole):0;
const p=axis(raw.phiPassed30d,raw.phiTickets30d),d=axis(raw.sensorParcelsFresh24h,raw.sensorParcels),i=axis(raw.proposalsApproved30d,raw.proposalsDecided30d);return [oneDecimal(100-p-d-i),p,d,i];}
function maturity(raw){const basisRecordCount=raw.journalTotal+raw.ticketTotal;if(basisRecordCount<MIN_OPERATING_RECORDS)return {ready:false,overall:null,shares:null};const spaces=[percent(raw.householdLinked,raw.householdTotal),mean([percent(raw.batchesInBand30d,raw.batchesFinished30d),percent(raw.journalReviewed,raw.journalTotal)]),mean([percent(raw.tickets30dWithCycle,raw.tickets30dValid),percent(raw.tickets30dValid,raw.tickets30d)]),raw.aiSample>=MIN_PROBATION_DECISIONS?percent(raw.aiMatched,raw.aiSample):null];return {ready:true,overall:mean(spaces),spaces,shares:shares(raw)}}
const empty={journalTotal:0,journalReviewed:0,ticketTotal:0,tickets30d:0,tickets30dValid:0,tickets30dWithCycle:0,householdTotal:0,householdLinked:0,batchesFinished30d:0,batchesInBand30d:0,aiSample:0,aiMatched:0,phiPassed30d:0,phiTickets30d:0,sensorParcels:0,sensorParcelsFresh24h:0,proposalsDecided30d:0,proposalsApproved30d:0};
function vitalityOperations(o){if(!o.hasData)return null;const compliance=o.totalAssets>0?(o.totalAssets-o.overdueMaintenanceAssets)/o.totalAssets:1;const validRate=o.totalOpsRecords30d>0?o.validOpsRecords30d/o.totalOpsRecords30d:0.85;const appBonus=Math.min(o.enabledAppCount,5)*3;let score=compliance*50+validRate*35+appBonus;if(o.overdueMaintenanceAssets>0)score-=o.overdueMaintenanceAssets*8;return Math.max(15,Math.min(100,Math.round(score)));}
const tests=[
 ['T01 no records',()=>{const v=maturity(empty);assert.equal(v.overall,null);return v}],
 ['T02 only P evidence',()=>{const v=maturity({...empty,journalTotal:5,journalReviewed:5});assert.equal(v.overall,100);assert.deepEqual(v.spaces,[null,100,null,null]);return v}],
 ['T03 missing IoT denominator',()=>{const v=shares({...empty,phiPassed30d:10,phiTickets30d:10});assert.deepEqual(v,[70,30,0,0]);return v}],
 ['T04 approved proposals but no autonomy',()=>{const v=shares({...empty,proposalsDecided30d:1,proposalsApproved30d:1});assert.deepEqual(v,[70,0,0,30]);return v}],
 ['T05 no operations records; five apps; hasData=true',()=>{const v=vitalityOperations({hasData:true,totalAssets:0,overdueMaintenanceAssets:0,totalOpsRecords30d:0,validOpsRecords30d:0,enabledAppCount:5});assert.equal(v,95);return v}],
 ['T06 reference DTI max, P supp=.33, D and I supp=0',()=>{const p=30*1*.33;const v=[oneDecimal(100-p),oneDecimal(p),0,0];assert.deepEqual(v,[90.1,9.9,0,0]);return v}],
];
for(const [name,run] of tests)console.log(name+' => '+JSON.stringify(run()));
console.log('6/6 reproduction assertions passed; NOT full application tests.');
