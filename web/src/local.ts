// Only rejected local HTTP/stream operations are evidence of a lost connection.
// A TypeError thrown while rendering a reply must keep its own classification.
export async function fromLocal<T>(operation: Promise<T>, signal?: AbortSignal) {
  try {
    return await operation
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof TypeError) {
      throw new Error('与 SPS 本机服务的连接中断。请用 sps status 检查服务状态。')
    }
    throw error
  }
}
