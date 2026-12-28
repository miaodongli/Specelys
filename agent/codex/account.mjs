import { Runtime, PublicError, hasLogin } from './runtime.mjs'

export class Account {
  constructor(create = () => new Runtime({ provider: 'codex' }), logged = hasLogin) {
    this.create = create
    this.logged = logged
  }
  async request(action) {
    if (action === 'status') {
      if (this.failure) throw new PublicError(this.failure)
      return { loggedIn: !this.pending && this.logged(), pending: !!this.pending }
    }
    this.failure = undefined
    if (action === 'cancel') {
      const id = this.pending
      this.pending = undefined
      if (id) await this.runtime.rpc('account/login/cancel', { loginId: id })
      this.close()
      return { loggedIn: this.logged() }
    }
    if (!['login', 'logout'].includes(action)) throw new PublicError('无效的登录操作。')
    this.close()
    const r = (this.runtime = this.create())
    r.on('event', ({ method, params }) => {
      if (method === 'account/login/completed' && this.pending && params.loginId === this.pending) {
        this.pending = undefined
        if (!params.success) this.failure = 'ChatGPT 未完成授权，请重新登录。'
        this.close()
      }
    })
    r.on('closed', () => {
      if (this.runtime === r && this.pending) {
        this.failure = '登录进程退出，请重新登录。'
        this.pending = undefined
      }
    })
    try {
      await r.start()
      if (action === 'logout') {
        await r.rpc('account/logout', null)
        this.close()
        return { loggedIn: false }
      }
      // A device code also works when no localhost callback is reachable.
      let result
      try {
        result = await r.rpc('account/login/start', { type: 'chatgpt' })
      } catch {
        result = await r.rpc('account/login/start', { type: 'chatgptDeviceCode' })
      }
      const url = new URL(result.authUrl || result.verificationUrl)
      if (
        !result.loginId ||
        !['https://auth.openai.com', 'https://chatgpt.com'].includes(url.origin)
      )
        throw Error()
      this.pending = result.loginId
      return { loggedIn: false, pending: true, authUrl: url.href, userCode: result.userCode }
    } catch {
      this.close()
      throw new PublicError(
        action === 'login'
          ? '无法发起 ChatGPT 授权，请检查网络、运行时或登录回调端口。'
          : '退出登录失败，请重试。',
      )
    }
  }
  close() {
    this.pending = undefined
    this.runtime?.stop()
    this.runtime = undefined
  }
}
