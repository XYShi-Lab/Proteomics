import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
let checks = 0;
function check(name, result) { assert.ok(result, name); checks++; console.log('✓ ' + name); }
const csv = [
  'Gene names,UniProt IDs,Fold change ratio,P value,Functional protein group,Group color',
  'RPS16,P62249,3,0.001,Ribosomal proteins,#D0E3F2',
  'RPL32,P62910,4,0.001,Ribosomal proteins,#D0E3F2',
  'MCM3,P25205,5,0.001,DNA replication factors,#EEF0D2',
  'PCNA;PCNA2,P12004,2,0.001,DNA replication factors,#EEF0D2',
  'PRKDC,P78527,6,0.001,DNA repair / recombination,#CBDFEC',
  'NPM1,P06748,2,0.001,Ribosome biogenesis / rRNA processing,#DBEACD',
  // Shared identifiers must not spread a row's curated category to another row.
  'RPS16,P62249,3,0.002,Test distinct row category,#123456',
].join('\n');
const term = 'ribosome (GO:0005840)';
const gmt = [...Array.from({length:65}, (_,i)=>`regulation of ribosome process ${i} (GO:${String(i).padStart(7,'0')})\t\tDECOY${i}`),
  `${term}\t\tRPS16\tRPL32`].join('\n');
const session = {version:1,clusters:[
  {name:'transcription',color:'#1baf7a',shape:'square',genes:['RPS16','PRKDC','NPM1'],accessions:[],source:'60 terms'},
  {name:'nucleolus',color:'#e87ba4',shape:'triangle-down',genes:['MCM3','PCNA','PRKDC'],accessions:[],source:'legacy'},
]};
try {
  for (const entry of ['index.html','volcano-studio.html']) {
    console.log('\n' + entry);
    const page = await browser.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    let fallbackRequests = 0;
    await page.route('**://**', async route => {
      const url=route.request().url();
      if(url.startsWith('file:')) return route.continue();
      if(url.includes('/datasetStatistics')) return route.fulfill({json:{statistics:['GO_Cellular_Component_2026','GO_Biological_Process_2026','GO_Molecular_Function_2026','CORUM','Jensen_COMPARTMENTS'].map(libraryName=>({libraryName,numTerms:66}))}});
      if(url.includes('/geneSetLibrary')) return route.fulfill({body:gmt,contentType:'text/plain'});
      if(url.includes('/uniprotkb/stream')) return route.fulfill({status:503,body:'unavailable'});
      if(url.includes('/uniprotkb/search')) {
        if (url.includes('cursor=page2') || decodeURIComponent(url).includes('go:0005840')) fallbackRequests++;
        const header='Entry\tGene Names (primary)\tGene Names\n';
        if(url.includes('cursor=page2')) return route.fulfill({body:header+'P62249\tRPS16\tRPS16\n',contentType:'text/plain'});
        return route.fulfill({body:header+Array.from({length:500},(_,i)=>`X${i}\tG${i}\tG${i}`).join('\n')+'\n',contentType:'text/plain',headers:{'Access-Control-Expose-Headers':'Link',Link:'<https://rest.uniprot.org/uniprotkb/search?cursor=page2>; rel="next"'}});
      }
      return route.abort();
    });
    await page.goto(pathToFileURL(path.join(root,entry)).href);
    const upload = async (name,text) => page.setInputFiles('#fileInput',{name,mimeType:'text/plain',buffer:Buffer.from(text)});
    await upload('regression.csv',csv);
    await page.waitForFunction(()=>VP.state.records.length===7);
    await upload('old-format.json',JSON.stringify(session));
    await page.waitForFunction(()=>VP.state.clusters.some(c=>c.name==='transcription'));
    const result=await page.evaluate(()=>VP.state.records.map(r=>({
      expected:r.curatedGroup,displayed:VP.plot.styleFor(r,VP.state).cluster?.name,
      color:VP.plot.styleFor(r,VP.state).color,inputColor:r.groupColor,x:r.xRaw,
      overlaps:r.clusters.length,
    })));
    check('curated categories override legacy GO unions for every row',result.every(r=>r.expected===r.displayed));
    check('curated table colors reach the renderer',result.every(r=>r.color===r.inputColor));
    check('linear fold changes retain their intended scale',Math.abs(result[0].x-Math.log2(3))<1e-10);
    check('all GO memberships are retained for audit',result[0].overlaps===2);
    check('overlap notice is visible',await page.locator('#clusterOverlapNotice').evaluate(e=>!e.hidden));

    const search = await page.evaluate(async()=>{
      await VP.api.loadLibrary('GO_Cellular_Component_2026');
      return VP.api.searchLibrary('GO_Cellular_Component_2026','ribosome',60).map(t=>t.term);
    });
    check('exact term survives the 60-result limit despite appearing last in GMT',search.length===60&&search[0]===term);
    await page.click('.rail-btn[data-panel="clusters"]');
    await page.selectOption('#selLibrary','GO_Cellular_Component_2026');
    await page.fill('#inpTermSearch','ribosome');
    await page.click('#btnTermSearch');
    await page.waitForFunction(()=>VP.state.termHits.length===60);
    check('bulk union requires explicit selection',await page.locator('#btnAddAllOne').isDisabled());
    await page.locator('.term-pick').first().check();
    await page.click('#btnAddAllOne');
    await page.waitForFunction(()=>VP.state.clusters.some(c=>c.name==='ribosome (GO:0005840)'));
    const added=await page.evaluate(()=>{
      const c=VP.state.clusters.find(c=>c.name==='ribosome (GO:0005840)');
      return {genes:[...c.genes],source:c.source,members:c.members};
    });
    check('selected ribosome excludes unrelated keyword hits',added.genes.length===2&&added.genes.includes('RPS16'));
    check('union retains exact source library and constituent term',added.source==='GO_Cellular_Component_2026'&&added.members[0]===term);

    const downloadPromise=page.waitForEvent('download');
    await page.evaluate(()=>document.querySelector('#btnSaveSession').click());
    const download=await downloadPromise;
    const saved=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
    check('saved settings preserve source term provenance and curated group identity',saved.clusters.some(c=>c.curatedGroup==='Ribosomal proteins')&&saved.clusters.some(c=>c.members?.[0]===term));
    await upload('roundtrip.json',JSON.stringify(saved));
    check('restoring settings preserves curated priority',await page.evaluate(()=>VP.state.records.every(r=>VP.plot.styleFor(r,VP.state).cluster.name===r.curatedGroup)));

    // Uncurated rows still use explicit order, which can now be changed in the UI.
    await upload('uncurated.csv','Gene names,Fold change ratio,P value\nPRKDC,2,0.001');
    await page.waitForFunction(()=>VP.state.records.length===1);
    await upload('overlap.json',JSON.stringify(session));
    await page.waitForFunction(()=>VP.state.clusters.length===2);
    check('uncurated priority is visible and deterministic',await page.evaluate(()=>VP.plot.styleFor(VP.state.records[0],VP.state).cluster.name==='transcription'));
    await page.locator('.cl-order button[title="Raise color priority"]').nth(1).click();
    check('priority control changes the actual plotted style',await page.evaluate(()=>VP.plot.styleFor(VP.state.records[0],VP.state).cluster.name==='nucleolus'));

    const paged=await page.evaluate(async()=>{const r=await VP.api.fetchGoMembers('GO:0005840',9606);return {n:r.n,found:r.genes.has('RPS16')};});
    check('UniProt stream fallback follows pages beyond the first 500 proteins',paged.n===501&&paged.found&&fallbackRequests===2);

    if(process.env.CURATED_CSV_PATH) {
      await page.setInputFiles('#fileInput',process.env.CURATED_CSV_PATH);
      await page.waitForFunction(()=>VP.state.records.length>100);
      if(process.env.ORIGINAL_PNG_PATH) {
        await page.setInputFiles('#fileInput',process.env.ORIGINAL_PNG_PATH);
        await page.waitForFunction(()=>VP.state.clusters.some(c=>c.source==='60 terms'));
      }
      const audit=await page.evaluate(()=>VP.state.records.map(r=>({gene:r.genes.join(';'),curated:r.curatedGroup,displayed:VP.plot.styleFor(r,VP.state).cluster?.name,color:VP.plot.styleFor(r,VP.state).color,expectedColor:r.groupColor})));
      check(`all ${audit.length} user table rows agree with their curated groups`,audit.every(r=>r.curated===r.displayed));
      check('all 16 user ribosomal rows are assigned correctly',audit.filter(r=>r.curated==='Ribosomal proteins').length===16);
      check('all user table colors survive restoring the original PNG',audit.every(r=>r.color===r.expectedColor));
      if(process.env.AUDIT_OUTPUT) fs.writeFileSync(process.env.AUDIT_OUTPUT,JSON.stringify(audit,null,2));
    }
    check('no uncaught browser errors',errors.length===0);
    await page.close();
  }
  console.log(`\n${checks} GO assignment checks passed.`);
} finally { await browser.close(); }
