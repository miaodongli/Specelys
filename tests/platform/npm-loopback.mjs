// Standalone release acceptance. Run with a directory of npm tarballs and
// measured records, or --public next|latest|<version> <expected-version>.
// Only a single-file private developer pack uses the historical smoke suite.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import {
  createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync,
  writeFileSync, readdirSync, realpathSync, rmSync, statSync, renameSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'

const [source='dist',tag,expected]=process.argv.slice(2)
const online=source==='--public'
if(!online && statSync(source).isFile()) {
  await import('./npm-single.mjs')
} else {
  await run()
}

async function run(){
  const target=process.platform+'-'+process.arch
  const win=process.platform==='win32'
  const runtime='specelys-'+target
  const folder=resolve(source)
  const records=new Map()
  const routes=[]
  const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'sps-install-'))
  const registry=createServer((req,res)=>{
    const path=req.url.slice(1)
    routes.push(path)
    const record=records.get(path)
    if(req.method==='GET' && record) {
      const pkg=record.manifest
      const version=pkg.version
      res.writeHead(200,{'content-type':'application/json'})
      return res.end(JSON.stringify({name:pkg.name,'dist-tags':{next:version,latest:version},
        versions:{[version]:{...pkg,dist:{integrity:record.integrity,tarball:origin+record.filename}}}}))
    }
    const file=[...records.values()].find(r=>r.filename===path)
    if(req.method==='GET' && file){
      res.writeHead(200,{'content-type':'application/octet-stream','content-length':file.size})
      return createReadStream(join(folder,file.filename)).pipe(res)
    }
    res.writeHead(404).end()
  })
  let origin='https://registry.npmjs.org/'
  if(!online) {
    for(const name of ['specelys',runtime]){
      const record=JSON.parse(readFileSync(join(folder,name+'.json')))
      assert.equal(record.manifest.name,name)
      assert.equal(record.filename,name+'-'+record.manifest.version+'.tgz')
      const hash=createHash('sha512')
      for await (const data of createReadStream(join(folder,record.filename)))hash.update(data)
      assert.equal('sha512-'+hash.digest('base64'),record.integrity)
      records.set(name,record)
    }
    const main=records.get('specelys')
    assert.equal(main.commit,records.get(runtime).commit)
    // npm resolves packuments of incompatible optional dependencies. Expose
    // their actual manifests but no other-platform binary on an install runner.
    for(const name of Object.keys(main.manifest.optionalDependencies)){
      if(records.has(name))continue
      const other=JSON.parse(readFileSync(join(folder,name+'.json')))
      assert.equal(other.commit,main.commit)
      assert.equal(other.manifest.name,name)
      assert.equal(other.manifest.version,main.manifest.version)
      records.set(name,other)
    }
    assert.equal(records.size,4)
    registry.listen(0,'127.0.0.1')
    await once(registry,'listening')
    origin='http://127.0.0.1:'+registry.address().port+'/'
  }
  const version=online?expected:records.get('specelys').manifest.version
  assert.match(version,/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/)
  if(online)assert(['next','latest',version].includes(tag))
  const requested=!online||tag==='latest'?'specelys':'specelys@'+tag
  const prefix=join(dir,'prefix')
  const node=dirname(process.execPath)
  const bin=win?prefix:join(prefix,'bin')
  const moduleRoot=join(prefix,win?'':'lib','node_modules','specelys')
  const entry=join(moduleRoot,'bin/sps.mjs')
  const env={
    HOME:dir,USERPROFILE:dir,
    PATH:[bin,node,...(win?[join(process.env.SystemRoot,'System32'),process.env.SystemRoot]:['/usr/bin','/bin'])].join(delimiter),
    npm_config_registry:origin,npm_config_cache:join(dir,'npm-cache'),npm_config_prefix:prefix,
    npm_config_userconfig:join(dir,'.npmrc'),npm_config_globalconfig:join(dir,'global-npmrc'),
    npm_config_audit:'false',npm_config_fund:'false',npm_config_update_notifier:'false',
    npm_config_yes:'true',SPS_PORT:'0',SPS_NO_OPEN:'1',LANG:'en_US.UTF-8',
  }
  for(const name of ['TMPDIR','SystemRoot','WINDIR','LOCALAPPDATA','APPDATA','SystemDrive','ComSpec','TEMP','TMP','PATHEXT']){
    if(process.env[name])env[name]=process.env[name]
  }
  if(win){
    // Chrome resolves profile children via the known-folders API. Splitting
    // USERPROFILE and AppData across unrelated roots breaks its profile checks.
    env.APPDATA=join(dir,'AppData','Roaming')
    env.LOCALAPPDATA=join(dir,'AppData','Local')
    mkdirSync(env.APPDATA,{recursive:true})
    mkdirSync(env.LOCALAPPDATA,{recursive:true})
  }
  const npm=[process.env.npm_execpath,join(node,'node_modules/npm/bin/npm-cli.js'),
    join(node,'../lib/node_modules/npm/bin/npm-cli.js'),join(node,'npm')].find(p=>p&&existsSync(p))
  assert(npm,'Need npm from the Node install')
  const spawnTest=(exe,args,options={})=>spawn(exe,args,{
    cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:online?600000:180000,...options})
  const sps=(...argv)=>win?spawnTest(process.env.ComSpec,['/d','/c','sps.cmd',...argv]):spawnTest(join(bin,'sps'),argv)
  async function collect(child,ok=true) {
    const done=once(child,'close')
    let output=''
    for(const stream of [child.stdout,child.stderr])stream.on('data',v=>{output+=v})
    const [status]=await done
    if((status===0)!==ok)throw Error('Unexpected exit '+status+' '+output.slice(-2700))
    return output.trim()
  }
  const npmRun=(...args)=>collect(spawnTest(process.execPath,[npm,...args]))
  async function launch(){
    const child=sps('web','--no-open','--port','0')
    const done=once(child,'close')
    const timeout=setTimeout(()=>child.kill(),45000)
    let launched=false
    child.stderr.pipe(process.stderr,{end:false})
    try{
      for await (const line of createInterface({input:child.stdout})){
        const url=line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
        if(!url)continue
        const port=new URL(url).port
        const html=await fetch(url)
        assert.equal(html.status,200)
        assert.match(await html.text(),/<title>Specelys/)
        assert((await collect(sps('status','--port',port))).includes('SPS '+version+' '))
        const response=await fetch(url+'api/library',{method:'POST',headers:{origin:url.slice(0,-1),'X-SPS':'workbench','content-type':'application/json'},body:'{"action":"index"}'})
        assert.equal(response.status,200)
        assert(Array.isArray((await response.json()).projects))
        await collect(sps('stop','--port',port))
        launched=true
      }
      assert.equal((await done)[0],0)
      assert(launched)
    }finally{
      clearTimeout(timeout)
      if(child.exitCode===null)child.kill()
    }
  }
  let passed=false
  try {
    console.log('Testing',requested,target,process.version,'expected',version,online?'public':'loopback')
    await npmRun('install','-g',requested)
    const pkg=JSON.parse(readFileSync(join(moduleRoot,'package.json')))
    assert.equal(pkg.version,version)
    assert.equal(pkg.private,undefined)
    assert.deepEqual(Object.values(pkg.optionalDependencies),[version,version,version])
    const deps=join(moduleRoot,'node_modules')
    assert.deepEqual(readdirSync(deps).filter(n=>n.startsWith('specelys-')),[runtime])
    const platform=join(deps,runtime)
    const runtimeMeta=JSON.parse(readFileSync(join(platform,'package.json')))
    assert.equal(runtimeMeta.version,version)
    if(!online)assert.deepEqual(routes.filter(s=>s.endsWith('.tgz')).sort(),
      [records.get('specelys').filename,records.get(runtime).filename].sort())
    for(const rel of ['sdk','tests','docs','node_modules/.bin','backend','.sps-test','.npmrc','.env'])
      assert(!existsSync(join(moduleRoot,rel)),rel)
    assert.equal(await collect(sps('--version')),version)
    console.log(await collect(sps('doctor')))
    const used=readdirSync(prefix,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
      .reduce((a,e)=>a+statSync(join(e.parentPath,e.name)).size,0)
    console.log('installedBytes',used,'downloads',routes.filter(s=>s.endsWith('.tgz')))
    await launch()
    const tests=dirname(dirname(fileURLToPath(import.meta.url)))
    console.log(await collect(spawnTest(process.execPath,[join(tests,'native/storage.mjs'),moduleRoot])))
    const marker=join(dir,'.specelys','preserve.dat')
    writeFileSync(marker,'local-only')
    const dbPath=join(dir,'.specelys','library.sqlite')
    const verifyData=()=>{
      assert.equal(readFileSync(marker,'utf8'),'local-only')
      const db=new DatabaseSync(dbPath,{readOnly:true})
      try {
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
        assert.equal(db.prepare('PRAGMA user_version').get().user_version,20)
      } finally {db.close()}
    }
    await npmRun('install','-g',requested)
    verifyData()
    await launch()
    const saved=join(deps,'.hidden-runtime')
    renameSync(platform,saved)
    assert.match(await collect(sps('doctor'),false),/缺少 SPS|运行时/)
    renameSync(saved,platform)
    const metaPath=join(platform,'package.json')
    const original=readFileSync(metaPath)
    writeFileSync(metaPath,JSON.stringify({...runtimeMeta,version:'0.0.0'}))
    assert.match(await collect(sps('doctor'),false),/运行时版本/)
    writeFileSync(metaPath,original)
    await collect(sps('doctor'))
    if(process.env.SPS_TEST_BROWSER==='1'){
      const testEnv={...env, SPS_NATIVE:'1',SPS_CLI:entry,SPS_TEST_TEMP:join(dir,'homes')}
      for(const key of ['ProgramFiles','ProgramFiles(x86)','ProgramW6432','LD_LIBRARY_PATH','SPS_CHROMIUM','SPS_PLAYWRIGHT','SPS_TEST_PLUGINS','SPS_SCREENSHOTS','PLAYWRIGHT_BROWSERS_PATH']){
        if(process.env[key])testEnv[key]=process.env[key]
      }
      for(const name of ['browser-acceptance','meter-switch-browser','compact-recovery-browser','space-browser','native/acceptance']){
        if(process.env.SPS_SCREENSHOTS)testEnv.SPS_SCREENSHOTS=join(process.env.SPS_SCREENSHOTS,name)
        console.log('installed browser suite',name)
        console.log(await collect(spawnTest(process.execPath,[join(tests,name+'.mjs')],{env:testEnv,timeout:300000})))
      }
    }
    await npmRun('uninstall','-g','specelys')
    verifyData()
    assert(!existsSync(entry))
    await npmRun('install','-g',requested)
    verifyData()
    assert.equal(await collect(sps('--version')),version)
    await launch()
    await npmRun('uninstall','-g','specelys')
    verifyData()
    passed=true
    console.log('PASS',target,version,'install, restart, update, corrupt package, reinstall, uninstall')
  }finally{
    registry.closeAllConnections()
    registry.close()
    assert.equal(realpathSync.native(dir),dir)
    assert.equal(dirname(dir),realpathSync.native(tmpdir()))
    if(passed)rmSync(dir,{recursive:true,force:true,maxRetries:3})
    else console.error('Private test folder:',dir)
  }
}
