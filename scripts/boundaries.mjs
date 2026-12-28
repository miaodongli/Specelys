// Keep the review cheap enough for npm test on a fresh checkout. This is
// a dependency/literal check, not a replacement for sandbox or browser tests.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const base = fileURLToPath(new URL('..', import.meta.url))
const native = [
  /(?:std::)?os::(?:unix|linux|windows|fd)\b|\blibc::|(?:tokio::)?signal::unix|\bUnix(?:Listener|Stream|Datagram)\b|#\[cfg\([^\]]*(?:unix|target_os|target_arch)/,
  /(?:\bprocess\.(?:getuid|getgid|geteuid|getegid|getgroups|setuid|setgid|platform|arch|umask|kill)\b|\b(?:WSL_INTEROP|USERPROFILE|SPS_WINDOWS_HOME)\b|\b(?:SIGTERM|SIGKILL|SIGHUP|SIGINT|O_NOFOLLOW|O_DIRECTORY|O_NONBLOCK)\b)/,
  /(?:\/proc\/|\/dev\/(?:urandom|null)|\/usr\/(?:s?bin|lib)|\/mnt\/(?:[a-z]\/|wsl)|\/run\/WSL|\/tmp\/specelys-|--(?:unshare|ro-bind|bind-fd)|\bbwrap\b|\bdpapi\b|\bxdg-open\b)/i,
  /\b(?:os\.(?:get(?:e?uid|e?gid)|setsid|killpg|uname)|sys\.platform|platform\.(?:system|machine)|ctypes\.CDLL)\b/,
  /['"](?:node:)?(?:child_process|os|fs(?:\/promises)?)['"]|\b(?:std::process|tokio::process)::Command\b/,
  /(?:^|[/'"])platform\/(?:linux|darwin|win32)(?:[/'".]|$)|\bplatform::(?:linux|darwin|windows)\b/,
]
const wire = [
  /[.]\s*rpc\s*\(|\b(?:experimentalApi|dynamicTools|developerInstructions|collaborationMode|reasoning_effort|model_provider|model_catalog_json|codex_app_server_protocol|CODEX_HOME)\b/,
  /["'](?:thread\/(?:start|inject_items|compact\/start|tokenUsage\/updated)|turn\/(?:start|started|completed|interrupt|steer)|item\/(?:tool\/call|completed|started|agentMessage\/delta|reasoning\/summaryTextDelta)|model\/list|account\/(?:read|logout|login\/[^'"]+))["']/,
  /\bcodex-app-server\b|vendor\/codex\/|\bfeatures\.(?:multi_agent|remote_models|code_mode|memories|external_agent_memory_import)\b/,
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"][^'"]*\/codex\/(?!index\.mjs['"])/,
]
export function violations(file, source) {
  const flags = []
  const platform = /^(?:backend\/src|agent)\/platform\//.test(file)
  const adapter = file.startsWith('agent/codex/')
  const scopes = []
  // The SDK's optional Windows browser fixture is a native integration test.
  if (!platform && file !== 'sdk/examples/arrows/browser.mjs') scopes.push(['绕过平台层', native])
  if (!platform && !adapter) scopes.push(['绕过 Codex 适配层', wire])
  if (platform)
    scopes.push([
      '平台层反向依赖业务',
      [
        /from\s+['"][^'"]*(?:\/(?:session|contract|library|connections|providers|project-view|artifacts|release)\.mjs|\/codex\/)/,
        /crate::(?:agent|plugins|lifecycle|jobs)::/,
      ],
    ])
  if (adapter)
    scopes.push([
      '协议层反向依赖业务',
      [
        /from\s+['"][^'"]*\/(?:session|contract|library|connections|project-view|artifacts|release)\.mjs/,
      ],
    ])
  if (file.startsWith('agent/') || file.startsWith('bin/'))
    scopes.push(['硬编码 Core 版本', [/['"](?:rust-v)?\d+\.\d{2,}\.\d+['"]/]])
  const lines = source.split('\n')
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n].trim()
    if (file.endsWith('.rs') && line === '#[cfg(test)]' && lines[n + 1]?.trim() === 'mod tests {')
      break
    if (!line || line.startsWith('//') || line.startsWith('#!')) continue
    for (const [reason, checks] of scopes)
      if (checks.some((re) => re.test(line))) flags.push({ file, line: n + 1, reason })
  }
  return flags
}
export function checkBoundaries() {
  const errors = []
  function scan(dir) {
    for (const entry of readdirSync(join(base, dir), { withFileTypes: true })) {
      const name = dir + '/' + entry.name
      if (entry.isDirectory()) scan(name)
      else if (/\.(?:[cm]?js|tsx?|rs|py)$/.test(name))
        errors.push(...violations(name, readFileSync(join(base, name), 'utf8')))
    }
  }
  for (const folder of ['agent', 'backend/src', 'bin', 'web/src', 'sdk']) scan(folder)
  return errors
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = checkBoundaries()
  if (issues.length) {
    console.error(JSON.stringify(issues, null, 2))
    process.exitCode = 1
  } else console.log('SPS 平台与 Codex 依赖边界检查通过')
}
