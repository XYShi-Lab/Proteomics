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
  `${term}\t\tRPS16\tRPL32`, 'preribosome (GO:0030684)\t\tNPM1\tRPS16', 'Transcription complex fixture A\t\tJUN', 'Transcription complex fixture B\t\tFOS', 'Repair fixture\t\tPRKDC'].join('\n');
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
    const initialClusterCount = await page.evaluate(()=>VP.state.clusters.length);
    await page.click('#btnSelectAllTerms');
    check('Select all checks every displayed library result without adding clusters',await page.evaluate(n=>VP.state.termHits.every(it=>it.selected)&&Array.from(document.querySelectorAll('.term-pick')).every(el=>el.checked)&&VP.state.clusters.length===n,initialClusterCount));
    check('selection buttons precede Combine selected on the same row',await page.evaluate(()=>{const buttons=['btnSelectAllTerms','btnUnselectAllTerms','btnAddAllOne'].map(id=>document.getElementById(id).getBoundingClientRect());return buttons.every(b=>Math.abs(b.top-buttons[0].top)<1)&&buttons[0].right<=buttons[1].left&&buttons[1].right<=buttons[2].left;}));
    await page.click('#btnUnselectAllTerms');
    check('Unselect all clears every checkbox and disables bulk addition',await page.evaluate(()=>VP.state.termHits.every(it=>!it.selected)&&Array.from(document.querySelectorAll('.term-pick')).every(el=>!el.checked))&&await page.locator('#btnAddAllOne').isDisabled()&&await page.locator('#btnAddAllSep').isDisabled());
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

    const pickCluster = async name => {
      const names = await page.locator('.cl-name').evaluateAll(els => els.map(e => e.value));
      await page.locator('.cl-pick').nth(names.indexOf(name)).check();
    };
    const saveFormat = async () => {
      const pending = page.waitForEvent('download');
      await page.evaluate(()=>document.querySelector('#btnSaveSession').click());
      return JSON.parse(fs.readFileSync(await (await pending).path(),'utf8'));
    };
    const groupAudit = () => page.evaluate(()=>VP.state.records.map(r=>({
      original:r.curatedGroup, group:VP.plot.styleFor(r,VP.state).cluster?.name,
      color:VP.plot.styleFor(r,VP.state).color,shape:VP.plot.styleFor(r,VP.state).shape,
    })));
    await page.fill('#inpTermSearch','preribosome');
    await page.click('#btnTermSearch');
    await page.waitForFunction(()=>VP.state.termHits.length===1 && VP.state.termHits[0].title.startsWith('preribosome'));
    await page.locator('.term-add').click();
    await page.waitForFunction(()=>VP.state.clusters.some(c=>c.name==='preribosome (GO:0030684)'));
    await pickCluster(term);
    await pickCluster('preribosome (GO:0030684)');
    await page.fill('#inpGroupName','Ribosomal and preribosomal');
    await page.click('#btnGroupSelected');
    const libraryAudit=await groupAudit();
    check('explicit library combination styles the union despite existing table categories',[0,1,5,6].every(i=>libraryAudit[i].group==='Ribosomal and preribosomal'));
    check('library combination leaves proteins outside the selected union unchanged',[2,3,4].every(i=>libraryAudit[i].group===libraryAudit[i].original));
    check('combined library sources retain both exact terms',await page.evaluate(()=>{const c=VP.state.clusters.find(c=>c.manualGroup);return c.members.includes('ribosome (GO:0005840)')&&c.members.includes('preribosome (GO:0030684)');}));

    // Imported categories must combine by row, without leaking through aliases.
    await upload('before-grouping.json',JSON.stringify(saved));
    await page.waitForFunction(()=>!VP.state.clusters.some(c=>c.manualGroup));
    await pickCluster('Ribosomal proteins');
    await pickCluster('Ribosome biogenesis / rRNA processing');
    await page.fill('#inpGroupName','Ribosomal machinery');
    await page.click('#btnGroupSelected');
    let grouped=await groupAudit();
    check('table groups combine while original per-row categories stay intact',[0,1,5].every(i=>grouped[i].group==='Ribosomal machinery')&&grouped[0].original==='Ribosomal proteins'&&grouped[5].original==='Ribosome biogenesis / rRNA processing');
    check('same-gene row in an unselected category is not pulled into a table combination',grouped[6].group==='Test distinct row category');
    check('unrelated table groups are unchanged',[2,3,4].every(i=>grouped[i].group===grouped[i].original));
    const names=await page.locator('.cl-name').evaluateAll(els=>els.map(e=>e.value));
    const combinedRow=page.locator('.cluster').nth(names.indexOf('Ribosomal machinery'));
    await combinedRow.locator('input[type="color"]').evaluate(e=>{e.value='#336699';e.dispatchEvent(new Event('input',{bubbles:true}));});
    await combinedRow.locator('select[title="Marker shape"]').selectOption('diamond');
    grouped=await groupAudit();
    check('one color and shape apply to every row in the combined table group',[0,1,5].every(i=>grouped[i].color==='#336699'&&grouped[i].shape==='diamond'));
    const combinedSaved=await saveFormat();
    check('saved format preserves combined category identities and explicit display priority',combinedSaved.clusters.some(c=>c.name==='Ribosomal machinery'&&c.manualGroup&&c.curatedGroups.length===2));
    await upload('combined-format.json',JSON.stringify(combinedSaved));
    await page.waitForFunction(()=>VP.state.clusters.some(c=>c.name==='Ribosomal machinery'));
    await upload('reloaded.csv',csv);
    await page.waitForFunction(()=>VP.state.sourceName==='reloaded.csv');
    grouped=await groupAudit();
    check('format restore and data reload preserve combined style without recreating its source groups',[0,1,5].every(i=>grouped[i].group==='Ribosomal machinery'&&grouped[i].color==='#336699')&&await page.evaluate(()=>!VP.state.clusters.some(c=>c.curatedGroup==='Ribosomal proteins')));
    await pickCluster('Ribosomal machinery');
    await pickCluster('DNA repair / recombination');
    await page.fill('#inpGroupName','Expanded group');
    await page.click('#btnGroupSelected');
    grouped=await groupAudit();
    check('a combined group can be combined again without losing category membership',[0,1,4,5].every(i=>grouped[i].group==='Expanded group')&&grouped[6].group==='Test distinct row category');

    await upload('before-search-combination.json',JSON.stringify(saved));
    await page.waitForFunction(()=>!VP.state.clusters.some(c=>c.manualGroup));
    await page.fill('#inpTermSearch','ribosome');
    await page.click('#btnTermSearch');
    await page.waitForFunction(()=>VP.state.termHits.length===60);
    const hitNames=await page.locator('.term-name').allTextContents();
    for(const name of [term,'preribosome (GO:0030684)']) await page.locator('.term-pick').nth(hitNames.indexOf(name)).check();
    await page.click('#btnAddAllOne');
    await page.waitForFunction(()=>VP.state.clusters.some(c=>c.manualGroup));
    grouped=await groupAudit();
    check('Combine selected search results creates one shared display group for just the chosen union',[0,1,5,6].every(i=>grouped[i].group==='Union of 2 selected GO terms')&&[2,3,4].every(i=>grouped[i].group===grouped[i].original));
    const combinedLibrarySaved=await saveFormat();
    await upload('library-combined-format.json',JSON.stringify(combinedLibrarySaved));
    grouped=await groupAudit();
    check('combined library priority survives saved-format restoration',[0,1,5,6].every(i=>grouped[i].group==='Union of 2 selected GO terms'));

    await upload('before-mixed-combination.json',JSON.stringify(saved));
    await page.waitForFunction(()=>!VP.state.clusters.some(c=>c.manualGroup));
    await pickCluster(term);
    await pickCluster('DNA replication factors');
    await page.fill('#inpGroupName','Mixed sources');
    await page.click('#btnGroupSelected');
    grouped=await groupAudit();
    check('library and table groups can combine while other categories stay unchanged',[0,1,2,3,6].every(i=>grouped[i].group==='Mixed sources')&&[4,5].every(i=>grouped[i].group===grouped[i].original));

    const beforeClear = await page.evaluate(()=>({table:VP.state.table, records:VP.state.records.map(r=>({gene:r.genes,group:r.curatedGroup,x:r.x,p:r.p,cls:r.cls})),thresholds:VP.state.thresholds}));
    await page.locator('.cl-mute').last().click();
    await page.locator('.cl-vis').first().click();
    await page.evaluate(()=>VP.state.enrich.annotated.add('test-overlay'));
    await page.click('#btnClearClusters');
    check('one click clears combined, curated, hidden and muted overlays',await page.evaluate(()=>VP.state.clusters.length===0&&VP.state.records.every(r=>!r.clusters&&!r.muted)));
    check('clearing resets cluster controls and enrichment overlay selection',await page.locator('#btnClearClusters').isDisabled()&&await page.locator('#btnGroupSelected').isDisabled()&&await page.evaluate(()=>VP.state.enrich.annotated.size===0&&document.querySelector('#clusterOverlapNotice').hidden));
    const afterClear = await page.evaluate(()=>({table:VP.state.table, records:VP.state.records.map(r=>({gene:r.genes,group:r.curatedGroup,x:r.x,p:r.p,cls:r.cls})),thresholds:VP.state.thresholds}));
    check('clearing preserves input data, original categories and thresholds',JSON.stringify(beforeClear)===JSON.stringify(afterClear));
    await page.fill('#inpTermSearch','preribosome');
    await page.click('#btnTermSearch');
    await page.waitForFunction(()=>VP.state.termHits.length===1);
    await page.locator('.term-add').click();
    await page.waitForFunction(()=>VP.state.clusters.length===1);
    check('clusters can be added again after clearing',await page.locator('#btnClearClusters').isEnabled());

    await page.fill('#inpTermSearch','Transcription complex fixture');
    await page.click('#btnTermSearch');
    await page.waitForFunction(()=>VP.state.termHits.length===2);
    check('library search previews zero dataset matches', (await page.locator('.term-meta').allTextContents()).every(t=>t.startsWith('0 matching protein(s)')));
    await page.click('#btnSelectAllTerms');
    await page.click('#btnAddAllOne');
    await page.waitForFunction(()=>VP.state.clusters.length===2);
    check('zero-overlap second cluster explains why it is absent from the plot',(await page.locator('.cluster-meta').last().textContent()).includes('No matching proteins — nothing to plot'));
    check('bulk-add reports no matching proteins instead of generic success',(await page.locator('#toasts').textContent()).includes('will not appear on the plot'));
    await page.fill('#inpTermSearch','Repair fixture');
    await page.click('#btnTermSearch');
    await page.waitForFunction(()=>VP.state.termHits.length===1);
    check('library search previews actual matching rows',(await page.locator('.term-meta').textContent()).startsWith('1 matching protein(s)'));
    await page.locator('.term-add').click();
    await page.waitForFunction(()=>VP.state.clusters.length===3);
    check('a subsequent matching cluster appears alongside the first cluster',await page.evaluate(()=>VP.plot.visibleClusters(VP.state).some(c=>c.name==='Repair fixture')&&VP.plot.visibleClusters(VP.state).some(c=>c.name.startsWith('preribosome'))&&VP.plot.styleFor(VP.state.records.find(r=>r.genes.includes('PRKDC')),VP.state).cluster.name==='Repair fixture'));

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
