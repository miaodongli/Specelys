// Separate five-minute integration test. No shorter test-only timeout in the host.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {writeFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {sandbox} from './isolation-fixture.mjs'
import {observe} from './worker-observer.mjs'

test('运行满 300 秒的隔离进程自动终止并清理，插件可卸载', {timeout:340000},async t=>{
  const s=await sandbox(t,{custom:{
    program:'#!/bin/sh\nexec /plugin/idle\n',
    extra:dir=>{
      writeFileSync(join(dir,'idle.c'),'#include <unistd.h>\nint main(void){sleep(380);return 0;}\n')
      execFileSync('cc',[join(dir,'idle.c'),'-o',join(dir,'idle')])
      return ['idle']
    }
  }})
  const report=observe(s.child.pid,s.home)
  const start=Date.now()
  console.log('Testing',process.env.SPS_CLI,'start',new Date().toISOString())
  const response=await s.run({signal:AbortSignal.timeout(325000)})
  const ms=Date.now()-start
  console.log('Elapsed',ms,'ms',response.status)
  assert(ms>=299000&&ms<325000)
  assert.equal(response.status,504)
  assert.match((await response.json()).error,/超时/)
  await wait(250)
  const end=report()
  assert.deepEqual(readdirSync(s.work),[])
  assert.equal(end.jobs.length,1)
  assert(end.jobs.every(j=>!j.alive&&!j.exists))
  assert.equal(end.handles,0)
  assert.equal(end.running,0)
  assert.equal((await s.manage('uninstall')).status,200)
})
