import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { sandbox } from './isolation-fixture.mjs'
import { observe } from './worker-observer.mjs'

test('缺失插件或沙箱时拒绝执行，不回退到系统程序', async (t) => {
  for (const options of [{ absent: true }, { noSandbox: true }]) {
    const inst = await sandbox(t, options)
    const res = await inst.run()
    assert.equal(res.status, options.absent ? 409 : 503)
    if (options.noSandbox) assert.match((await res.json()).error, /隔离/)
    assert.deepEqual(readdirSync(inst.work), [])
  }
})
test('拒绝未声明的操作、文件权限、工程写入和错误的调用标识', async (t) => {
  const custom = {
    manifest: {
      permissions: ['compute'],
      operations: [
        {
          id: 'action',
          title: '测试',
          mode: 'action',
          description: '检查请求',
          input: {},
          returns: 'OK',
        },
      ],
    },
  }
  const { run, work } = await sandbox(t, { custom })
  const file = new File(['sample'], 'sample.data')
  for (const data of [
    { files: [file] },
    { fields: { operation: 'unknown' } },
    { fields: { output: 'output.txt' } },
    { route: 'save', files: [file] },
  ]) {
    assert.equal((await run(data)).status, 403)
  }
  for (const field of ['document', 'instance', 'job'])
    assert.equal((await run({ fields: { [field]: 'bad' } })).status, 400)
  assert.equal((await run({ fields: { files: ['../input'] } })).status, 400)
  assert.deepEqual(readdirSync(work), [])
})
function worker(port) {
  return (dir) => {
    const program = join(dir, 'probe.c')
    writeFileSync(
      program,
      `#define _GNU_SOURCE
#include <arpa/inet.h>
#include <sched.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <assert.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(void) {
  assert(!strcmp(getenv("HOME"),"/job/home")&&!strcmp(getenv("TMPDIR"),"/job/tmp"));
  assert(!getenv("SPS_PRIVATE_SENTINEL")&&!getenv("SPS_WEB_ROOT"));
  const char *hidden[]={"/mnt","/home","/root","/etc","/run","/proc","/sys","/usr/lib/wsl","/usr/bin/python3",NULL};
  for(int i=0; hidden[i];i++) assert(access(hidden[i],F_OK)!=0);
  assert(access("/plugin",W_OK)!=0&&access("/",W_OK)!=0);
  assert(unshare(CLONE_NEWUSER)!=0);
  int fd = socket(AF_INET,SOCK_STREAM,0);
  struct sockaddr_in addr={.sin_family=AF_INET,.sin_port=htons(${port}),.sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
  assert(fd<0||connect(fd,(struct sockaddr *)&addr,sizeof(addr))!=0);
  if(fd>=0)close(fd);
  assert(fclose(fopen("/tmp/local","w"))==0&&access("/job/tmp/local",F_OK)==0);
  assert(access("request.json",F_OK)==0);
  FILE *file=fopen("input-0","r");
  if(!file) return 1;
  char mode[64];
  assert(fscanf(file,"%63s",mode)==1);
  fclose(file);
  const char *out="response.json";
  if(!strcmp(mode,"link"))return symlink("/home/outside",out);
  if(!strcmp(mode,"hardlink"))return link("input-0",out);
  if(!strcmp(mode,"fifo"))return mkfifo(out,0600);
  if(!strcmp(mode,"bad-permissions")){
    fclose(fopen("home/private","w"));chmod("home",0);
    fputs("PRIVATE_SENTINEL",stderr);
    return 3;
  }
  if(!strcmp(mode,"children")){
    chmod("/job",0777);
    if(!fork()){fclose(fopen("running","w"));chmod("home",0);}
    sleep(15); return 0;
  }
  if(!strcmp(mode,"crash"))abort();
  FILE *answer=fopen(out,"w");
  fputs(!strcmp(mode,"ok")?"{\\"value\\":42}":"invalid",answer);
  return fclose(answer);
}`,
    )
    execFileSync('cc', ['-O2', '-Wall', '-Werror', program, '-o', join(dir, 'probe')])
    return ['probe']
  }
}
async function withWorker(t, extra = {}) {
  let attempts = 0
  const server = createServer((s) => {
    attempts++
    s.destroy()
  })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const s = await sandbox(t, {
    ...extra,
    prepare: ({ env }) => {
      env.SPS_PRIVATE_SENTINEL = 'PRIVATE_SENTINEL'
    },
    custom: { program: '#!/bin/sh\nexec /plugin/probe\n', extra: worker(server.address().port) },
  })
  const run = (mode, signal) => s.run({ files: [new File([mode], 'explicit.txt')], signal })
  const hold = async () => {
    const before = new Set(readdirSync(s.work))
    const ctrl = new AbortController()
    const pending = run('children', ctrl.signal).catch((err) => err)
    for (let i = 0; i < 300; i++) {
      const name = readdirSync(s.work).find(
        (x) => !before.has(x) && existsSync(join(s.work, x, 'job/running')),
      )
      if (name) return { ctrl, pending, name }
      await wait(10)
    }
    throw Error('任务没有启动')
  }
  return { s, run, hold, attempts: () => attempts }
}
test('只能读任务文件，原文件留在项目。工作进程断网，拒收输出链接、管道、损坏结果，异常退出能重试', async (t) => {
  const { s, run, attempts } = await withWorker(t)
  const note = join(s.home, 'outside')
  writeFileSync(note, 'preserved')
  for (const mode of [
    'ok',
    'link',
    'hardlink',
    'fifo',
    'broken',
    'bad-permissions',
    'crash',
    'ok',
  ]) {
    const res = await run(mode)
    const data = await res.json()
    assert.equal(res.status, mode === 'ok' ? 200 : 502, mode + ' ' + JSON.stringify(data))
    if (mode === 'ok') assert.equal(data.value, 42)
    assert(!JSON.stringify(data).includes('PRIVATE_SENTINEL'))
    assert.equal(readFileSync(note, 'utf8'), 'preserved')
    assert.deepEqual(readdirSync(s.work), [])
  }
  assert.equal(attempts(), 0)
})
test('多个任务独立取消，运行中不能卸载，最后一个任务停止后回收进程树和句柄', async (t) => {
  const { s, run, hold } = await withWorker(t)
  const report = process.env.SPS_TEST_SERVER ? null : observe(s.child.pid, s.home)
  const a = await hold()
  const b = await hold()
  assert.notEqual(a.name, b.name)
  assert.equal(statSync(join(s.work, a.name)).mode & 0o777, 0o700)
  assert.equal(statSync(join(s.work, a.name, 'job')).mode & 0o777, 0o777)
  assert.equal((await s.manage('uninstall')).status, 409)
  assert.equal((await run('ok')).status, 200)
  for (const active of [a, b]) {
    active.ctrl.abort()
    assert.equal((await active.pending).name, 'AbortError')
    for (let i = 0; i < 100 && existsSync(join(s.work, active.name)); i++) await wait(20)
    assert(!existsSync(join(s.work, active.name)))
    if (active === a) {
      assert(existsSync(join(s.work, b.name)))
      assert.equal((await s.manage('disable')).status, 409)
    }
  }
  assert.deepEqual(readdirSync(s.work), [])
  if (report) {
    const data = report()
    assert(data.jobs.length >= 2 && data.peakWorkers >= 2)
    assert(!data.handles && !data.running)
    assert(data.jobs.every((x) => !x.alive && !x.exists))
  }
  assert.equal((await s.manage('uninstall')).status, 200)
})
test('服务强制中断后清理受管任务，未登记的同前缀目录保留', async (t) => {
  const { s, hold, run } = await withWorker(t, { direct: true })
  const note = join(s.work, 'sps-plugin-wrong')
  writeFileSync(note, 'keep')
  const a = await hold()
  await s.halt('SIGKILL')
  await a.pending
  await s.start()
  assert.equal((await run('ok')).status, 200)
  assert.deepEqual(readdirSync(s.work), ['sps-plugin-wrong'])
  assert.equal(readFileSync(note, 'utf8'), 'keep')
})
