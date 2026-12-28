// This small entry point keeps sps --version/status off the agent startup path.
export {
  localRequest,
  controlPresent,
  startServer,
  browserReady,
  openBrowser,
} from './linux/desktop.mjs'
