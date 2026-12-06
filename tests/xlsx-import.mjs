import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
let checks = 0;
function check(name, result) { assert.ok(result, name); console.log('✓ ' + name); checks++; }

// A real ZIP container exercises the public reader, including decompression.
function zip(files) {
  const chunks = [], directory = [];
  let offset = 0;
  for (const [name, xml] of Object.entries(files)) {
    const data = Buffer.from(xml), compressed = deflateRawSync(data), filename = Buffer.from(name);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    chunks.push(local, filename, compressed); directory.push(central, filename);
    offset += local.length + filename.length + compressed.length;
  }
  const dir = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, dir, end]);
}

function fixture(prefix, singleQuotes) {
  const uri = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relUri = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const files = {
    'xl/workbook.xml': `<workbook xmlns="${uri}" xmlns:link="${relUri}"><sheets><sheet name="Notes &amp; context" sheetId="7" link:id="notes"/><sheet name="Proteins" sheetId="9" link:id="data"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<pkg:Relationships xmlns:pkg="http://schemas.openxmlformats.org/package/2006/relationships"><pkg:Relationship Id="notes" Target="worksheets/notes.xml"/><pkg:Relationship Id="data" Target="/xl/worksheets/results.xml"/></pkg:Relationships>',
    'xl/sharedStrings.xml': `<sst xmlns="${uri}"><si><t>Gene names</t></si><si><r><t>RPS</t></r><r><t>16</t></r></si><si><t>literal &lt;x:row&gt; &amp; &#945;</t></si></sst>`,
    'xl/worksheets/notes.xml': `<worksheet xmlns="${uri}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Notes only</t></is></c></row></sheetData></worksheet>`,
    'xl/worksheets/results.xml': `<worksheet xmlns="${uri}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Fold change ratio</t></is></c><c r="C1" t="str"><v>P value</v></c><c r="D1" t="inlineStr"><is><t>Functional protein group</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>4</v></c><c r="C2"><v>1e-4</v></c><c r="D2" t="inlineStr"><is><r><t>Ribosomal </t></r><r><t>proteins</t></r></is></c><c r="F2" t="b"><v>1</v></c><c r="G2" t="s"><v>2</v></c></row><row r="3"/><row r="4"><c r="A4" t="inlineStr"><is><t/></is></c><c r="B4"/><c r="C4"><v>0.002</v></c></row></sheetData></worksheet>`,
  };
  for (const name of Object.keys(files)) {
    if (prefix && !name.endsWith('.rels')) files[name] = files[name]
      .replace(/<(\/?)([A-Za-z][\w]*)(?=[\s/>])/g, `<$1${prefix}:$2`)
      .replace(`xmlns="${uri}"`, `xmlns:${prefix}="${uri}"`);
    if (singleQuotes) files[name] = files[name].replace(/="([^"]*)"/g, "='$1'");
  }
  return zip(files);
}

try {
  for (const entry of ['index.html', 'volcano-studio.html']) {
    console.log('\n' + entry);
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**://**', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
    await page.goto(pathToFileURL(path.join(root, entry)).href);
    for (const [prefix, singleQuotes] of [['', false], ['x', false], ['sheetML', true]]) {
      const buffer = fixture(prefix, singleQuotes);
      const parsed = await page.evaluate(bytes => VP.xlsx.read(new Uint8Array(bytes).buffer), [...buffer]);
      check(`${prefix || 'default'} namespace resolves sheet names and nonstandard part paths`, parsed.sheets.length === 2 && parsed.sheets[0].name === 'Notes & context' && parsed.sheets[1].name === 'Proteins');
      const rows = parsed.sheets[1].rows;
      check('shared, inline, rich and cached strings decode alongside numeric cells', rows[1][0] === 'RPS16' && rows[1][1] === '4' && rows[1][2] === '1e-4' && rows[1][3] === 'Ribosomal proteins');
      check('sparse columns and literal XML-like text survive', rows[1][4] === '' && rows[1][5] === 'TRUE' && rows[1][6] === 'literal <x:row> & α');
      check('self-closing rows and cells do not consume the following row', rows.length === 4 && rows[2].length === 0 && rows[3][2] === '0.002');
      await page.setInputFiles('#fileInput', { name: `${prefix || 'default'}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
      await page.waitForFunction(name => VP.state.records.length === 1 && VP.state.sourceName.startsWith(name), `${prefix || 'default'}.xlsx`);
      check('upload selects the results sheet and plots the curated ribosomal row', await page.evaluate(() => VP.state.sourceName.includes('[Proteins]') && VP.state.records[0].xRaw === 2 && VP.state.records[0].p === 0.0001 && VP.plot.styleFor(VP.state.records[0], VP.state).cluster.name === 'Ribosomal proteins'));
    }
    if (process.env.CURATED_XLSX_PATH) {
      await page.setInputFiles('#fileInput', process.env.CURATED_XLSX_PATH);
      await page.waitForFunction(() => VP.state.records.length === 241);
      const result = await page.evaluate(() => ({
        count: VP.state.records.length, scale: VP.state.mapping.fcScale,
        first: { gene: VP.state.records[0].gene, x: VP.state.records[0].xRaw, p: VP.state.records[0].p },
        ribosomal: VP.state.records.filter(r => r.curatedGroup === 'Ribosomal proteins').length,
        categoriesCorrect: VP.state.records.every(r => VP.plot.styleFor(r, VP.state).cluster?.name === r.curatedGroup),
      }));
      check('actual workbook plots all 241 proteins with linear fold changes', result.count === 241 && result.scale === 'linear' && Math.abs(result.first.x - Math.log2(437.9)) < 1e-10 && result.first.p === 6.89e-5);
      check('actual workbook retains all curated categories, including 16 ribosomal rows', result.categoriesCorrect && result.ribosomal === 16);
    }
    check('no uncaught browser errors', errors.length === 0);
    await page.close();
  }
} finally { await browser.close(); }
console.log(`\n${checks} XLSX import checks passed.`);
