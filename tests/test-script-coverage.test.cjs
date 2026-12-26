'use strict';
// Every test file under tests/ must be run by `npm test`; a test nobody runs only looks like coverage.
// The lists live in package.json "testSuites" (scripts/run-tests.mjs runs them); a path may be a glob ("tests/tor-*.test.cjs").
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
// Every folder under tests/ is read (24 Dec: only its top was, and eight files in agent-shell, two of them red, ran nowhere).
// The only files that may be missing from the lists, each with its reason. A red test is no reason to leave one here for long: it needs an owner.
const RUN_ELSEWHERE={
  'tests/agent-shell/signin-live.test.mjs':'before a release: starts the app and opens the real sign-in pages (ACIRA_LIVE_SIGNIN=1)',
  'tests/agent/redteam-fixtures/panel/panel-redteam.test.tsx':'needs the panel\'s own vitest: tests/panel-attack-tests.test.mjs, on the node list, runs it',
  'tests/agent/e2e/realprobe/checks.test.mjs':'belongs to the live probe; RED since it was added: suite-workspace.json has a scenario after its teardown, needs its owner',
};
const testFiles=dir=>fs.readdirSync(path.join(__dirname,'..',dir),{withFileTypes:true}).flatMap(e=>e.isDirectory()?(e.name==='node_modules'?[]:testFiles(dir+'/'+e.name)):/\.test\.(cjs|mjs|js|jsx|ts|tsx)$/.test(e.name)?[dir+'/'+e.name]:[]);
test('npm test runs every test file in tests/ and its folders',()=>{
  const pkg=require('../package.json');
  assert.match(pkg.scripts.test,/node scripts\/run-tests\.mjs/,'npm test runs the suites');
  const paths=Object.values(pkg.testSuites).flat();
  const named=new Set(paths.filter(p=>!p.includes('*')));
  const globs=paths.filter(p=>p.includes('*')).map(p=>new RegExp('^'+p.replace(/\./g,'\\.').replace(/\*/g,'[^/]*')+'$'));
  const listed=file=>named.has(file)||globs.some(glob=>glob.test(file)),files=testFiles('tests');
  assert.ok(files.some(file=>file.startsWith('tests/agent-shell/')),'the folders are read');
  const unrun=files.filter(file=>!listed(file)&&!RUN_ELSEWHERE[file]);
  assert.deepEqual(unrun,[],`add these to "testSuites" in package.json (or delete them): ${unrun.join(', ')}`);
  for(const [file,reason] of Object.entries(RUN_ELSEWHERE)){
    assert.ok(files.includes(file),`${file} is gone: take it off RUN_ELSEWHERE`);
    assert.ok(!listed(file),`${file} is on a list now: take it off RUN_ELSEWHERE`);
    assert.ok(reason.length>20,`${file} needs its reason`);
  }
});
test('the test command stays short (cmd.exe refuses command lines over 8191 characters)',()=>{
  const script=require('../package.json').scripts.test;
  assert.ok(script.length<1000,`scripts.test is ${script.length} characters: keep file lists in "testSuites"`);
});
