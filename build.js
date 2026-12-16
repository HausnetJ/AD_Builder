// Bundles the library, generators, sample data and app into one HTML page.
'use strict';
const fs = require('fs');
const { SAMPLE_CSV, SAMPLE_V2 } = require('./test/fixtures.js');
const safe = (js) => js.replace(/<\/script/gi, '<\\/script');
let html = fs.readFileSync('src/page.html', 'utf8');
const parts = {
  '/*ADGEN*/': fs.readFileSync('src/adgen.js', 'utf8'),
  '/*GENERATORS*/': fs.readFileSync('src/generators.js', 'utf8'),
  '/*SAMPLE*/': 'const SAMPLE_CSV = ' + JSON.stringify(SAMPLE_CSV).replace(/</g, '\\u003c') + ';\nconst SAMPLE_V2 = ' + JSON.stringify(SAMPLE_V2).replace(/</g, '\\u003c') + ';',
  '/*APP*/': fs.readFileSync('src/app.js', 'utf8'),
};
for (const [k, v] of Object.entries(parts)) {
  if (!html.includes(k)) throw new Error('placeholder missing ' + k);
  html = html.split(k).join(safe(v));
}
fs.writeFileSync('dist/index.html', html);
console.log('dist/index.html', html.length, 'bytes');
