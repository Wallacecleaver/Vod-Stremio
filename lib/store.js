const fs = require('fs');
const path = require('path');
const DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data-local');
try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) { console.error('DATA_DIR:', e.message); }
const timers = {};
function load(name, def) {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')); } catch { return def; }
}
function save(name, obj) {
  clearTimeout(timers[name]);
  timers[name] = setTimeout(() => {
    try { fs.writeFileSync(path.join(DIR, name), JSON.stringify(obj)); }
    catch (e) { console.error('save', name, e.message); }
  }, 500);
}
module.exports = { load, save, DIR };
